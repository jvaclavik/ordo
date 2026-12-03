import { emptyDb, withPlan } from "../domain/db.ts";
import type { Db } from "../domain/types.ts";

const collections = [
  ["workspace", "workspaces"],
  ["folder", "folders"],
  ["status", "statuses"],
  ["item", "items"],
  ["tag", "tags"],
  ["itemTag", "itemTags"],
  ["person", "people"],
  ["dependency", "dependencies"],
  ["itemLink", "itemLinks"],
  ["milestone", "milestones"],
  ["savedView", "savedViews"],
  ["rule", "rules"],
] as const;

export type Kind = (typeof collections)[number][0];
type DbKey = (typeof collections)[number][1];

const keyOf = new Map<Kind, DbKey>(
  collections.map(([kind, key]) => [kind, key])
);

export type SyncRow = {
  kind: Kind;
  appId: string;
  payload: string;
  deleted: boolean;
};

type Row = {
  id: string;
  updatedAt: string;
  isDeleted: boolean;
  title?: string;
  name?: string;
  [key: string]: unknown;
};

export type SyncConflict = {
  id: string;
  kind: Kind;
  entityId: string;
  label: string;
  fields: string[];
  mine: string | null;
  theirs: string | null;
};

export type QuietMerge = {
  id: string;
  keep: string | null;
  drop: string | null;
};

function canonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonValue);
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort())
    sorted[key] = canonValue(source[key]);
  return sorted;
}

export function canon(value: unknown): string {
  return JSON.stringify(canonValue(value));
}

export function rowsFromDb(db: Db): SyncRow[] {
  const rows: SyncRow[] = [];
  for (const [kind, key] of collections) {
    for (const entity of db[key]) {
      if (!entity || typeof entity.id !== "string") continue;
      rows.push({
        kind,
        appId: entity.id,
        payload: canon(entity),
        deleted: false,
      });
    }
  }
  return rows;
}

function parseRow(payload: string): Row | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { id?: unknown }).id !== "string"
  )
    return null;
  return parsed as Row;
}

export function dbFromRows(rows: readonly SyncRow[]): Db | null {
  const db = emptyDb();
  for (const row of rows) {
    const key = keyOf.get(row.kind);
    if (!key) continue;
    const parsed = parseRow(row.payload);
    if (!parsed) continue;
    if (row.deleted) {
      if (parsed.isDeleted === true) continue;
      (db[key] as unknown[]).push(parsed);
      continue;
    }
    (db[key] as unknown[]).push(parsed);
  }
  if (db.folders.length === 0 || db.workspaces.length === 0) return null;
  return collapseInboxes(withPlan(db));
}

export function fingerprint(db: Db): string {
  return rowsFromDb(db)
    .map((row) => `${row.kind}\n${row.appId}\n${row.payload}`)
    .sort()
    .join("\n");
}

export function isUntouched(db: Db): boolean {
  const folders = db.folders.filter((folder) => !folder.isDeleted);
  return (
    db.items.length === 0 &&
    db.tags.length === 0 &&
    db.people.length === 0 &&
    db.rules.length === 0 &&
    db.savedViews.length === 0 &&
    db.itemLinks.length === 0 &&
    db.milestones.length === 0 &&
    db.dependencies.length === 0 &&
    db.itemTags.length === 0 &&
    folders.length <= 1 &&
    folders.every((folder) => folder.system === "inbox")
  );
}

export function collapseInboxes(db: Db): Db {
  const inboxes = db.folders.filter(
    (folder) => !folder.isDeleted && folder.system === "inbox"
  );
  if (inboxes.length <= 1) return db;
  const itemsIn = (id: string) =>
    db.items.filter((item) => !item.isDeleted && item.folderId === id).length;
  const [keep, ...rest] = [...inboxes].sort((a, b) => {
    const byItems = itemsIn(b.id) - itemsIn(a.id);
    if (byItems !== 0) return byItems;
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
    return a.id < b.id ? -1 : 1;
  });
  if (!keep) return db;
  const drop = new Set(rest.map((folder) => folder.id));
  const keepStatuses = db.statuses.filter(
    (status) => status.folderId === keep.id && !status.isDeleted
  );
  const statusMap = new Map<string, string>();
  const statuses = db.statuses.map((status) => {
    if (status.isDeleted || !drop.has(status.folderId)) return status;
    const clash = keepStatuses.find(
      (candidate) => candidate.meaning === status.meaning
    );
    if (clash) {
      statusMap.set(status.id, clash.id);
      return { ...status, isDeleted: true };
    }
    statusMap.set(status.id, status.id);
    return { ...status, folderId: keep.id };
  });
  const mapStatus = (id: string | null) => (id ? statusMap.get(id) ?? id : id);
  return {
    ...db,
    folders: db.folders.map((folder) => {
      if (drop.has(folder.id)) return { ...folder, isDeleted: true };
      if (folder.parentId && drop.has(folder.parentId))
        return { ...folder, parentId: keep.id };
      return folder;
    }),
    statuses,
    items: db.items.map((item) => {
      if (!drop.has(item.folderId)) return item;
      return { ...item, folderId: keep.id, statusId: mapStatus(item.statusId) };
    }),
    rules: db.rules.map((rule) => {
      const actionFolderId = drop.has(rule.actionFolderId)
        ? keep.id
        : rule.actionFolderId;
      const actionStatusId = mapStatus(rule.actionStatusId);
      if (
        actionFolderId === rule.actionFolderId &&
        actionStatusId === rule.actionStatusId
      )
        return rule;
      return { ...rule, actionFolderId, actionStatusId };
    }),
    savedViews: db.savedViews.map((view) => {
      const folderId =
        view.folderId && drop.has(view.folderId) ? keep.id : view.folderId;
      const queryFolder =
        view.query.folderId && drop.has(view.query.folderId)
          ? keep.id
          : view.query.folderId;
      if (folderId === view.folderId && queryFolder === view.query.folderId)
        return view;
      return {
        ...view,
        folderId,
        query: { ...view.query, folderId: queryFolder },
      };
    }),
  };
}

const metaKeys = new Set(["updatedAt", "createdAt", "editedAt"]);

export function dbKeyFor(kind: string): DbKey | null {
  return keyOf.get(kind as Kind) ?? null;
}

export function substance(value: unknown): string {
  if (!value || typeof value !== "object") return canon(value);
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (metaKeys.has(key)) continue;
    copy[key] = (value as Record<string, unknown>)[key];
  }
  return canon(copy);
}

function asRows(db: Db, key: DbKey): Row[] {
  return db[key] as unknown as Row[];
}

function labelOf(row: Row | null, other: Row | null): string {
  const source = row ?? other;
  if (!source) return "Položka";
  if (typeof source.title === "string" && source.title.trim())
    return source.title.trim();
  if (typeof source.name === "string" && source.name.trim())
    return source.name.trim();
  return "Položka";
}

function later(a: unknown, b: unknown): string {
  const left = typeof a === "string" ? a : "";
  const right = typeof b === "string" ? b : "";
  return left > right ? left : right;
}

function changedKeys(base: Row, row: Row): string[] {
  const keys = new Set([...Object.keys(base), ...Object.keys(row)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (metaKeys.has(key)) continue;
    if (canon(base[key]) !== canon(row[key])) changed.push(key);
  }
  return changed;
}

function crossesDelete(base: Row, local: Row, remote: Row): boolean {
  const left = changedKeys(base, local);
  const right = changedKeys(base, remote);
  return (
    (left.includes("isDeleted") && right.some((key) => key !== "isDeleted")) ||
    (right.includes("isDeleted") && left.some((key) => key !== "isDeleted"))
  );
}

function quietHit(
  quiet: readonly QuietMerge[],
  id: string,
  local: Row | null,
  remote: Row | null
): Row | null | undefined {
  const match = quiet.find((entry) => entry.id === id);
  if (!match) return undefined;
  const left = local ? substance(local) : null;
  const right = remote ? substance(remote) : null;
  if (left === match.keep && right === match.drop) return local;
  if (right === match.keep && left === match.drop) return remote;
  return undefined;
}

function mergeFields(
  kind: Kind,
  base: Row | null,
  local: Row,
  remote: Row
): { row: Row; conflict: SyncConflict | null } {
  const row: Row = { ...local };
  const fields: string[] = [];
  const keys = new Set([
    ...Object.keys(local),
    ...Object.keys(remote),
    ...(base ? Object.keys(base) : []),
  ]);
  for (const key of keys) {
    if (metaKeys.has(key)) continue;
    const left = canon(local[key]);
    const right = canon(remote[key]);
    if (left === right) continue;
    const origin = base ? canon(base[key]) : null;
    if (base && left === origin) {
      row[key] = remote[key];
      continue;
    }
    if (base && right === origin) continue;
    fields.push(key);
  }
  row.updatedAt = later(local.updatedAt, remote.updatedAt);
  if ("editedAt" in local || "editedAt" in remote) {
    const edited = later(local.editedAt, remote.editedAt);
    row.editedAt = edited || null;
  }
  if (
    base &&
    crossesDelete(base, local, remote) &&
    !fields.includes("isDeleted")
  )
    fields.push("isDeleted");
  if (fields.includes("isDeleted")) row.isDeleted = false;
  return {
    row,
    conflict: fields.length ? conflictOf(kind, local, remote, fields) : null,
  };
}

function conflictOf(
  kind: Kind,
  mine: Row | null,
  theirs: Row | null,
  fields: string[]
): SyncConflict {
  const entityId = mine?.id ?? theirs?.id ?? "";
  return {
    id: `${kind}:${entityId}`,
    kind,
    entityId,
    label: labelOf(mine, theirs),
    fields: [...fields].sort(),
    mine: mine ? canon(mine) : null,
    theirs: theirs ? canon(theirs) : null,
  };
}

function mergeRow(
  kind: Kind,
  base: Row | null,
  local: Row | null,
  remote: Row | null,
  quiet: readonly QuietMerge[]
): { row: Row | null; conflict: SyncConflict | null } {
  const id = `${kind}:${local?.id ?? remote?.id ?? base?.id ?? ""}`;
  const settled = quietHit(quiet, id, local, remote);
  if (settled !== undefined) return { row: settled, conflict: null };
  if (!local && !remote) return { row: null, conflict: null };
  if (!local && remote) {
    if (base && substance(base) === substance(remote))
      return { row: null, conflict: null };
    if (base)
      return {
        row: { ...remote, isDeleted: false },
        conflict: conflictOf(kind, null, remote, ["isDeleted"]),
      };
    return { row: remote, conflict: null };
  }
  if (local && !remote) {
    if (base && substance(base) === substance(local))
      return { row: null, conflict: null };
    if (base)
      return {
        row: { ...local, isDeleted: false },
        conflict: conflictOf(kind, local, null, ["isDeleted"]),
      };
    return { row: local, conflict: null };
  }
  if (!local || !remote) return { row: local, conflict: null };
  if (substance(local) === substance(remote)) {
    return {
      row: {
        ...local,
        updatedAt: later(local.updatedAt, remote.updatedAt),
      },
      conflict: null,
    };
  }
  return mergeFields(kind, base, local, remote);
}

export function preserveUnseen(committed: Db, local: Db, remote: Db): Db {
  const next = structuredClone(local);
  for (const [, key] of collections) {
    const have = new Set(asRows(next, key).map((entity) => entity.id));
    const known = new Set(asRows(committed, key).map((entity) => entity.id));
    for (const entity of asRows(remote, key)) {
      if (have.has(entity.id) || known.has(entity.id)) continue;
      asRows(next, key).push(structuredClone(entity));
    }
  }
  return next;
}

export function reconcile(
  base: Db | null,
  local: Db,
  remote: Db,
  quiet: readonly QuietMerge[] = []
): { db: Db; conflicts: SyncConflict[] } {
  const merged = structuredClone(local);
  const conflicts: SyncConflict[] = [];
  for (const [kind, key] of collections) {
    const baseRows = new Map(
      (base ? asRows(base, key) : []).map((entity) => [entity.id, entity])
    );
    const localRows = new Map(
      asRows(local, key).map((entity) => [entity.id, entity])
    );
    const remoteRows = new Map(
      asRows(remote, key).map((entity) => [entity.id, entity])
    );
    const ids = new Set([
      ...baseRows.keys(),
      ...localRows.keys(),
      ...remoteRows.keys(),
    ]);
    const next: Row[] = [];
    for (const id of ids) {
      const outcome = mergeRow(
        kind,
        baseRows.get(id) ?? null,
        localRows.get(id) ?? null,
        remoteRows.get(id) ?? null,
        quiet
      );
      if (outcome.row) next.push(outcome.row);
      if (outcome.conflict) conflicts.push(outcome.conflict);
    }
    (merged[key] as unknown[]) = next;
  }
  return { db: collapseInboxes(merged), conflicts };
}

export function mergeLatest(remote: Db, local: Db): Db {
  const merged = structuredClone(remote);
  for (const [, key] of collections) {
    const rows = merged[key] as Array<{ id: string; updatedAt: string }>;
    const byId = new Map(rows.map((entity) => [entity.id, entity]));
    for (const entity of local[key] as Array<{
      id: string;
      updatedAt: string;
    }>) {
      const current = byId.get(entity.id);
      if (!current || current.updatedAt < entity.updatedAt)
        byId.set(entity.id, structuredClone(entity));
    }
    (merged[key] as unknown[]) = [...byId.values()];
  }
  return merged;
}
