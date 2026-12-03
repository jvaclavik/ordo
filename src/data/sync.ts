import {
  AppName,
  String as EvoluString,
  Mnemonic,
  NonEmptyTrimmedString100,
  createAppOwner,
  createEvolu,
  createIdFromString,
  createOwnerSecret,
  createQueryBuilder,
  createRandomBytes,
  createRun,
  id,
  maxLength,
  maxMutationSize,
  mnemonicToOwnerSecret,
  sqliteTrue,
  type Evolu,
} from "@evolu/common";
import { createEvoluDeps } from "@evolu/react-web";
import { isValidDb } from "../domain/db.ts";
import type { Db } from "../domain/types.ts";
import {
  getQuiet,
  ingestConflictDocs,
  recordConflicts,
  setConflictPublisher,
  type ConflictDoc,
} from "./conflicts.ts";
import {
  canon,
  dbFromRows,
  preserveUnseen,
  reconcile,
  rowsFromDb,
  type SyncRow,
} from "./syncMap.ts";

const SyncSchema = {
  doc: {
    id: id("Doc"),
    kind: NonEmptyTrimmedString100,
    appId: NonEmptyTrimmedString100,
    payload: maxLength(100_000)(EvoluString),
  },
};

const appName = AppName.orThrow("ordo");
const createQuery = createQueryBuilder(SyncSchema);
const docsQuery = createQuery((db) =>
  db.selectFrom("doc").select(["id", "kind", "appId", "payload", "isDeleted"])
);

const mnemonicKey = "ordo-sync-mnemonic";
const enabledKey = "ordo-sync-enabled";

export type SyncView = {
  enabled: boolean;
  mnemonic: string;
  phase: "idle" | "syncing" | "synced" | "offline" | "error";
  detail: string | null;
};

const listeners = new Set<() => void>();
let view: SyncView = {
  enabled: syncPreference(),
  mnemonic: "",
  phase: "idle",
  detail: null,
};
let evolu: Evolu<typeof SyncSchema> | null = null;
let deps: ReturnType<typeof createEvoluDeps> | null = null;
let written = new Map<string, string>();
let onRemote: ((db: Db) => void) | null = null;
let readLocal: (() => Db) | null = null;
let unlistenQuery: (() => void) | null = null;
let unlistenStatus: (() => void) | null = null;
let pushEnabled = false;
let acceptRemote = false;
let session = 0;
let committed: Db | null = null;
let applying = false;
let rerun = false;

function emit() {
  for (const listener of listeners) listener();
}

export function getSyncView() {
  return view;
}

export function subscribeSync(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setView(patch: Partial<SyncView>) {
  view = { ...view, ...patch };
  emit();
}

function syncPreference(): boolean {
  try {
    return localStorage.getItem(enabledKey) === "1";
  } catch {
    return false;
  }
}

function saveSyncPreference(on: boolean) {
  localStorage.setItem(enabledKey, on ? "1" : "0");
}

function storedMnemonic(): string | null {
  try {
    return localStorage.getItem(mnemonicKey);
  } catch {
    return null;
  }
}

function saveMnemonic(mnemonic: string) {
  localStorage.setItem(mnemonicKey, mnemonic);
}

function ownerFromMnemonic(mnemonic: string) {
  const parsed = Mnemonic.fromUnknown(mnemonic);
  if (!parsed.ok) return null;
  return createAppOwner(mnemonicToOwnerSecret(parsed.value));
}

function loadOwner() {
  const existing = storedMnemonic();
  if (existing) {
    const owner = ownerFromMnemonic(existing);
    if (owner) return owner;
  }
  const created = createAppOwner(
    createOwnerSecret({ randomBytes: createRandomBytes() })
  );
  saveMnemonic(created.mnemonic);
  return created;
}

function stableId(kind: string, appId: string) {
  return SyncSchema.doc.id.orThrow(createIdFromString(`${kind}:${appId}`));
}

function asRows(
  raw: ReadonlyArray<{
    kind: string | null;
    appId: string | null;
    payload: string | null;
    isDeleted: 0 | 1 | null;
  }>
): SyncRow[] {
  const rows: SyncRow[] = [];
  for (const row of raw) {
    if (!row.kind || !row.appId || row.payload == null) continue;
    if (row.isDeleted === 1) {
      rows.push({
        kind: row.kind as SyncRow["kind"],
        appId: row.appId,
        payload: row.payload,
        deleted: true,
      });
      continue;
    }
    rows.push({
      kind: row.kind as SyncRow["kind"],
      appId: row.appId,
      payload: row.payload,
      deleted: false,
    });
  }
  return rows;
}

function remember(rows: readonly SyncRow[]) {
  written = new Map();
  for (const row of rows) {
    if (row.deleted) continue;
    written.set(`${row.kind}:${row.appId}`, row.payload);
  }
}

function adopt(db: Db) {
  committed = db;
  remember(rowsFromDb(db));
}

export function seedSyncLocal(db: Db) {
  if (!committed) committed = structuredClone(db);
}

export function adoptSync(db: Db) {
  adopt(db);
}

function dbFromWritten(): Db | null {
  if (written.size === 0) return null;
  const rows: SyncRow[] = [];
  for (const [key, payload] of written) {
    const split = key.indexOf(":");
    rows.push({
      kind: key.slice(0, split) as SyncRow["kind"],
      appId: key.slice(split + 1),
      payload,
      deleted: false,
    });
  }
  return dbFromRows(rows);
}

function publish(rows: readonly SyncRow[]) {
  if (!acceptRemote || !onRemote) return;
  if (applying) {
    rerun = true;
    return;
  }
  const db = dbFromRows(rows);
  if (!db) return;
  applying = true;
  try {
    onRemote(db);
  } finally {
    applying = false;
    if (rerun) {
      rerun = false;
      publish(readRows());
    }
  }
}

function readRows() {
  if (!evolu) return [];
  return asRows(
    evolu.getQueryRows(docsQuery).filter((row) => row.kind !== "conflict")
  );
}

function conflictDocs(): ConflictDoc[] {
  if (!evolu) return [];
  const docs: ConflictDoc[] = [];
  for (const row of evolu.getQueryRows(docsQuery)) {
    if (row.kind !== "conflict" || !row.payload || row.isDeleted === 1)
      continue;
    try {
      const parsed = JSON.parse(row.payload) as ConflictDoc;
      if (!parsed || typeof parsed.id !== "string" || !parsed.kind) continue;
      docs.push(parsed);
    } catch {
      continue;
    }
  }
  return docs;
}

function tombstone(kind: string, appId: string) {
  if (!evolu) return;
  evolu.update("doc", { id: stableId(kind, appId), isDeleted: sqliteTrue });
}

function writeDiff(db: Db, extra: readonly SyncRow[] = []) {
  if (!evolu) return;
  const next = new Map<string, string>();
  for (const row of rowsFromDb(db)) {
    const key = `${row.kind}:${row.appId}`;
    next.set(key, row.payload);
    if (written.get(key) === row.payload) continue;
    if (row.payload.length > 100_000) {
      setView({
        phase: "error",
        detail: "Jedna položka je moc velká a nesynchronizovala se.",
      });
      continue;
    }
    const values = {
      id: stableId(row.kind, row.appId),
      kind: NonEmptyTrimmedString100.orThrow(row.kind),
      appId: NonEmptyTrimmedString100.orThrow(row.appId),
      payload: SyncSchema.doc.payload.orThrow(row.payload),
    };
    if (evolu.getMutationSize("doc", values) > maxMutationSize) {
      setView({
        phase: "error",
        detail: "Jedna položka je moc velká a nesynchronizovala se.",
      });
      continue;
    }
    evolu.upsert("doc", values);
    written.set(key, row.payload);
  }
  const gone = new Set<string>();
  for (const key of written.keys()) {
    if (!next.has(key)) gone.add(key);
  }
  for (const row of extra) {
    const key = `${row.kind}:${row.appId}`;
    if (!next.has(key)) gone.add(key);
  }
  for (const key of gone) {
    const split = key.indexOf(":");
    tombstone(key.slice(0, split), key.slice(split + 1));
    written.delete(key);
  }
}

function publishConflict(doc: ConflictDoc) {
  if (!evolu || !pushEnabled) return;
  try {
    const payload = canon(doc);
    if (payload.length > 100_000) return;
    const values = {
      id: stableId("conflict", doc.id),
      kind: NonEmptyTrimmedString100.orThrow("conflict"),
      appId: NonEmptyTrimmedString100.orThrow(doc.id),
      payload: SyncSchema.doc.payload.orThrow(payload),
    };
    if (evolu.getMutationSize("doc", values) > maxMutationSize) return;
    evolu.upsert("doc", values);
  } catch {
    return;
  }
}

export function noteLocal(db: Db, opts?: { replace?: boolean }): Db | null {
  if (!pushEnabled || !evolu) return null;
  try {
    const docs = readRows();
    const remote = dbFromRows(docs);
    const local =
      remote && committed && !opts?.replace
        ? preserveUnseen(committed, db, remote)
        : db;
    const reconciled = remote
      ? reconcile(
          opts?.replace ? remote : dbFromWritten() ?? committed,
          local,
          remote,
          getQuiet()
        )
      : { db: local, conflicts: [] };
    recordConflicts(reconciled.conflicts);
    if (!isValidDb(reconciled.db)) return db;
    writeDiff(reconciled.db, opts?.replace && remote ? rowsFromDb(remote) : []);
    adopt(reconciled.db);
    return reconciled.db;
  } catch (error) {
    if (!pushEnabled || !evolu) return null;
    setView({
      phase: "error",
      detail:
        error instanceof Error ? error.message : "Synchronizace se nepovedla.",
    });
    return null;
  }
}

function refreshStatus() {
  if (!syncPreference() || !evolu || !deps) return;
  const state = deps.syncState.get();
  const transports = (state?.transports ?? []) as Array<{
    connection: { type: string };
  }>;
  const connections = transports.map((transport) => transport.connection.type);
  if (connections.length === 0) {
    setView({ phase: "syncing", detail: null });
    return;
  }
  if (connections.every((type) => type === "Disconnected")) {
    setView({
      phase: "offline",
      detail:
        "Bez spojení. Data jsou na tomto zařízení a odešlou se, až se spojení vrátí.",
    });
    return;
  }
  if (connections.some((type) => type === "Open")) {
    setView({ phase: "synced", detail: null });
    return;
  }
  setView({ phase: "syncing", detail: null });
}

function request() {
  if (!evolu) return;
  evolu.requestSync(evolu.appOwner.id);
}

let opening = false;
let watching = false;

function watchNetwork(readLocal: () => Db, apply: (db: Db) => void) {
  if (watching) return;
  watching = true;
  const again = () => {
    if (!syncPreference()) return;
    if (evolu) request();
    else void startSync(readLocal, apply);
  };
  window.addEventListener("online", again);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") again();
  });
  window.setInterval(again, 60_000);
}

async function disposeEvolu(instance: Evolu<typeof SyncSchema>) {
  const token = (Symbol as unknown as { asyncDispose?: symbol }).asyncDispose;
  if (!token) return;
  const dispose = (instance as unknown as Record<symbol, () => Promise<void>>)[
    token
  ];
  if (dispose) await dispose.call(instance);
}

async function stopSync() {
  session += 1;
  pushEnabled = false;
  acceptRemote = false;
  unlistenQuery?.();
  unlistenQuery = null;
  unlistenStatus?.();
  unlistenStatus = null;
  const current = evolu;
  evolu = null;
  written = new Map();
  committed = null;
  setConflictPublisher(null);
  setView({ enabled: false, mnemonic: "", phase: "idle", detail: null });
  if (current) await disposeEvolu(current);
}

export function setSyncEnabled(on: boolean) {
  try {
    saveSyncPreference(on);
  } catch {
    setView({
      phase: "error",
      detail: "Nastavení se nepodařilo uložit.",
    });
    return;
  }
  if (!on) {
    void stopSync();
    return;
  }
  setView({ enabled: true, phase: "syncing", detail: null });
  if (readLocal && onRemote) void startSync(readLocal, onRemote);
}

export async function startSync(read: () => Db, apply: (db: Db) => void) {
  readLocal = read;
  onRemote = apply;
  if (!syncPreference()) return;
  const ticket = session;
  watchNetwork(read, apply);
  if (evolu || opening) {
    request();
    return;
  }
  opening = true;
  try {
    deps ??= createEvoluDeps();
    const owner = loadOwner();
    const run = createRun(deps);
    const created = await run.ok(
      createEvolu(SyncSchema, {
        appName,
        appOwner: owner,
      })
    );
    if (ticket !== session || !syncPreference()) {
      await disposeEvolu(created);
      return;
    }
    evolu = created;
    saveMnemonic(evolu.appOwner.mnemonic);
    setView({
      enabled: true,
      mnemonic: evolu.appOwner.mnemonic,
      phase: "syncing",
      detail: null,
    });
    unlistenStatus = deps.syncState.subscribe(refreshStatus);
    await evolu.loadQuery(docsQuery);
    if (ticket !== session || !syncPreference()) return;
    setConflictPublisher(publishConflict);
    ingestConflictDocs(conflictDocs());
    unlistenQuery = evolu.subscribeQuery(docsQuery)(() => {
      ingestConflictDocs(conflictDocs());
      publish(readRows());
    });
    acceptRemote = true;
    pushEnabled = true;
    const initial = dbFromRows(readRows());
    if (initial) apply(initial);
    else noteLocal(read());
    request();
    refreshStatus();
  } catch (error) {
    if (ticket !== session || !syncPreference()) return;
    setView({
      enabled: true,
      phase: navigator.onLine ? "error" : "offline",
      detail: navigator.onLine
        ? error instanceof Error
          ? error.message
          : "Synchronizace se nepovedla."
        : "Bez spojení. Data jsou na tomto zařízení a odešlou se, až se spojení vrátí.",
    });
  } finally {
    opening = false;
  }
}

export function joinSync(mnemonic: string): string | null {
  const owner = ownerFromMnemonic(mnemonic.trim());
  if (!owner) return "Kód není platný.";
  if (owner.mnemonic === view.mnemonic)
    return "Tohle zařízení už tenhle kód používá.";
  saveMnemonic(owner.mnemonic);
  window.location.reload();
  return null;
}
