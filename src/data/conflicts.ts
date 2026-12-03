import {
  substance,
  type QuietMerge,
  type SyncConflict,
} from "./syncMap.ts";

export type ConflictChoice = "mine" | "theirs" | "both";

export type ConflictDoc = SyncConflict & {
  open: boolean;
  choice: ConflictChoice | null;
  updatedAt: string;
};

const listeners = new Set<() => void>();
let open: SyncConflict[] = [];
let quiet: QuietMerge[] = [];
let publishDoc: ((doc: ConflictDoc) => void) | null = null;
let applyChoice: ((conflict: SyncConflict, choice: ConflictChoice) => void) | null =
  null;

function emit() {
  for (const listener of listeners) listener();
}

export function getConflicts() {
  return open;
}

export function getQuiet() {
  return quiet;
}

export function subscribeConflicts(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function hydrateConflicts(
  nextOpen: SyncConflict[],
  nextQuiet: QuietMerge[]
) {
  open = nextOpen;
  quiet = nextQuiet;
  emit();
}

export function setConflictPublisher(fn: ((doc: ConflictDoc) => void) | null) {
  publishDoc = fn;
}

export function setConflictApplier(
  fn: ((conflict: SyncConflict, choice: ConflictChoice) => void) | null
) {
  applyChoice = fn;
}

function versions(conflict: SyncConflict) {
  return {
    mine: conflict.mine ? substance(JSON.parse(conflict.mine)) : null,
    theirs: conflict.theirs ? substance(JSON.parse(conflict.theirs)) : null,
  };
}

function alreadySettled(conflict: SyncConflict) {
  const pair = versions(conflict);
  return quiet.some(
    (entry) =>
      entry.id === conflict.id &&
      ((entry.keep === pair.mine && entry.drop === pair.theirs) ||
        (entry.keep === pair.theirs && entry.drop === pair.mine))
  );
}

export function recordConflicts(found: readonly SyncConflict[]) {
  let changed = false;
  for (const conflict of found) {
    if (alreadySettled(conflict)) continue;
    const index = open.findIndex((entry) => entry.id === conflict.id);
    if (index === -1) {
      open = [...open, conflict];
      changed = true;
      publishDoc?.({
        ...conflict,
        open: true,
        choice: null,
        updatedAt: new Date().toISOString(),
      });
      continue;
    }
    const current = open[index];
    if (
      !current ||
      (current.mine === conflict.mine && current.theirs === conflict.theirs)
    )
      continue;
    open = open.map((entry) => (entry.id === conflict.id ? conflict : entry));
    changed = true;
    publishDoc?.({
      ...conflict,
      open: true,
      choice: null,
      updatedAt: new Date().toISOString(),
    });
  }
  if (changed) emit();
}

export function resolveConflict(id: string, choice: ConflictChoice) {
  const conflict = open.find((entry) => entry.id === id);
  if (!conflict) return;
  const pair = versions(conflict);
  const keep = choice === "theirs" ? pair.theirs : pair.mine;
  const drop = choice === "theirs" ? pair.mine : pair.theirs;
  quiet = [...quiet.filter((entry) => entry.id !== id), { id, keep, drop }];
  open = open.filter((entry) => entry.id !== id);
  emit();
  applyChoice?.(conflict, choice);
  publishDoc?.({
    ...conflict,
    open: false,
    choice,
    updatedAt: new Date().toISOString(),
  });
}

export function ingestConflictDocs(docs: readonly ConflictDoc[]) {
  let changed = false;
  for (const doc of docs) {
    const conflict: SyncConflict = {
      id: doc.id,
      kind: doc.kind,
      entityId: doc.entityId,
      label: doc.label,
      fields: doc.fields,
      mine: doc.mine,
      theirs: doc.theirs,
    };
    if (doc.open) {
      if (alreadySettled(conflict)) continue;
      if (open.some((entry) => entry.id === doc.id)) continue;
      open = [...open, conflict];
      changed = true;
      continue;
    }
    if (!doc.choice || quiet.some((entry) => entry.id === doc.id)) continue;
    const pair = versions(conflict);
    const keep = doc.choice === "theirs" ? pair.theirs : pair.mine;
    const drop = doc.choice === "theirs" ? pair.mine : pair.theirs;
    quiet = [...quiet, { id: doc.id, keep, drop }];
    open = open.filter((entry) => entry.id !== doc.id);
    changed = true;
    applyChoice?.(conflict, doc.choice);
  }
  if (changed) emit();
}
