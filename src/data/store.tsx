import { openDB, type IDBPDatabase } from "idb";
import { nanoid } from "nanoid";
import { useSyncExternalStore } from "react";
import {
  readActivity,
  recordActivity,
  type ActivityEntry,
} from "../domain/activity.ts";
import { todayKey } from "../domain/dates.ts";
import { isValidDb, withPlan } from "../domain/db.ts";
import { needsLastReminderUrgent } from "../domain/horizon.ts";
import type { Op } from "../domain/op.ts";
import { freshDb, reduce } from "../domain/reduce.ts";
import { isOpenItem } from "../domain/select.ts";
import type { Ctx, Db } from "../domain/types.ts";
import {
  getConflicts,
  getQuiet,
  hydrateConflicts,
  recordConflicts,
  setConflictApplier,
  type ConflictChoice,
} from "./conflicts.ts";
import { adoptSync, noteLocal, seedSyncLocal, startSync } from "./sync.ts";
import {
  collapseInboxes,
  dbKeyFor,
  fingerprint,
  isUntouched,
  reconcile,
  type SyncConflict,
} from "./syncMap.ts";

export type Snap = {
  ready: boolean;
  db: Db;
  activity: ActivityEntry[];
  past: Db[];
  future: Db[];
  memoryOnly: boolean;
  persistError: string | null;
};

const listeners = new Set<() => void>();

let snap: Snap = {
  ready: false,
  db: freshDb(runtime()),
  activity: [],
  past: [],
  future: [],
  memoryOnly: false,
  persistError: null,
};

function runtime(): Ctx {
  return {
    now: new Date().toISOString(),
    today: todayKey(),
    id: () => nanoid(10),
  };
}

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnap() {
  return snap;
}

export function getDb(): Db {
  return snap.db;
}

export function isStoreReady(): boolean {
  return snap.ready;
}

export function subscribeStore(listener: () => void) {
  return subscribe(listener);
}

export function useSnap() {
  return useSyncExternalStore(subscribe, getSnap, getSnap);
}

let textTxn: string | null = null;

function bodyStroke(
  op: Op
): op is { type: "updateItem"; id: string; patch: ItemPatchBody } {
  if (op.type !== "updateItem" || op.fileInbox) return false;
  const keys = Object.keys(op.patch);
  return keys.length === 1 && keys[0] === "body";
}

type ItemPatchBody = { body: string | null };

export function dispatch(op: Op): Db {
  const stroke = bodyStroke(op);
  const continues = stroke && textTxn === op.id;
  if (!continues) textTxn = null;
  const before = snap.db;
  const db = reduce(before, op, runtime());
  if (db === before) return db;
  if (op.type === "replaceDb") replaceSync = true;
  const activity = [
    ...recordActivity(before, op, runtime()).reverse(),
    ...snap.activity,
  ].slice(0, 100);
  if (stroke) textTxn = op.id;
  snap = {
    ...snap,
    db,
    activity,
    past: continues ? snap.past : [...snap.past, before].slice(-40),
    future: [],
  };
  emit();
  queuePersist();
  return db;
}

export function undo() {
  textTxn = null;
  const previous = snap.past.at(-1);
  if (!previous) return;
  snap = {
    ...snap,
    db: previous,
    past: snap.past.slice(0, -1),
    future: [...snap.future, snap.db],
  };
  emit();
  queuePersist();
}

export function redo() {
  textTxn = null;
  const next = snap.future.at(-1);
  if (!next) return;
  snap = {
    ...snap,
    db: next,
    future: snap.future.slice(0, -1),
    past: [...snap.past, snap.db],
  };
  emit();
  queuePersist();
}

export function canUndo() {
  return snap.past.length > 0;
}

let timer = 0;
let database: IDBPDatabase | null = null;
let replaceSync = false;
let tabRev = 0;
let idbBase: Db | null = null;
const peer =
  typeof BroadcastChannel === "undefined"
    ? null
    : new BroadcastChannel("ordo-state");

function queuePersist() {
  if (!snap.ready) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(flushPersist, 40);
}

function flushPersist() {
  window.clearTimeout(timer);
  if (!snap.ready) return;
  const replace = replaceSync;
  replaceSync = false;
  const merged = noteLocal(snap.db, replace ? { replace: true } : undefined);
  if (merged && fingerprint(merged) !== fingerprint(snap.db)) {
    snap = { ...snap, db: merged, past: [], future: [] };
    emit();
  }
  if (!snap.memoryOnly && database) void persist();
}

function promoteLastReminders() {
  if (!snap.ready) return;
  const today = todayKey();
  const ops: Op[] = [];
  for (const item of snap.db.items) {
    if (!isOpenItem(snap.db, item) || !needsLastReminderUrgent(item, today))
      continue;
    ops.push({
      type: "updateItem",
      id: item.id,
      patch: { priority: "urgent" },
    });
  }
  if (ops.length > 0) dispatch({ type: "batch", ops });
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPersist);
  window.addEventListener("focus", promoteLastReminders);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPersist();
    else promoteLastReminders();
  });
}

type EntityRow = {
  id: string;
  title?: string;
  name?: string;
  isDeleted?: boolean;
  updatedAt?: string;
};

function readEntity(payload: string | null): EntityRow | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as EntityRow;
    return parsed && typeof parsed.id === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function cloneEntity(row: EntityRow): EntityRow {
  const copy = structuredClone(row);
  copy.id = nanoid(10);
  if (typeof copy.title === "string" && copy.title.trim())
    copy.title = `${copy.title} (druhá verze)`;
  if (typeof copy.name === "string" && copy.name.trim())
    copy.name = `${copy.name} (druhá verze)`;
  copy.isDeleted = false;
  copy.updatedAt = new Date().toISOString();
  return copy;
}

function placeEntity(
  db: Db,
  kind: string,
  row: EntityRow | null,
  id: string
): Db {
  const key = dbKeyFor(kind);
  if (!key) return db;
  const list = db[key] as unknown as EntityRow[];
  if (!row) {
    return {
      ...db,
      [key]: list.filter((entry) => entry.id !== id),
    } as Db;
  }
  const index = list.findIndex((entry) => entry.id === row.id);
  const next = list.slice();
  if (index === -1) next.push(row);
  else next[index] = row;
  return { ...db, [key]: next } as Db;
}

function applyConflict(conflict: SyncConflict, choice: ConflictChoice) {
  const mine = readEntity(conflict.mine);
  const theirs = readEntity(conflict.theirs);
  const chosen = choice === "theirs" ? theirs : mine;
  let db = placeEntity(snap.db, conflict.kind, chosen, conflict.entityId);
  if (choice === "both" && theirs) {
    const copy = cloneEntity(theirs);
    db = placeEntity(db, conflict.kind, copy, copy.id);
  }
  if (fingerprint(db) !== fingerprint(snap.db)) {
    snap = {
      ...snap,
      db,
      past: [...snap.past, snap.db].slice(-40),
      future: [],
    };
    emit();
  }
  queuePersist();
}

setConflictApplier(applyConflict);
peer?.addEventListener("message", () => {
  void absorbPeer();
});

async function absorbPeer() {
  if (!database || !idbBase) return;
  const storedRev =
    ((await database.get("kv", "stateRev")) as number | undefined) ?? 0;
  if (storedRev === tabRev) return;
  const stored = await database.get("kv", "state");
  if (!isValidDb(stored)) {
    tabRev = storedRev;
    return;
  }
  const merged = reconcile(
    idbBase,
    snap.db,
    collapseInboxes(withPlan(stored)),
    getQuiet()
  );
  recordConflicts(merged.conflicts);
  tabRev = storedRev;
  idbBase = merged.db;
  if (fingerprint(merged.db) === fingerprint(snap.db)) return;
  snap = { ...snap, db: merged.db, past: [], future: [] };
  emit();
  noteLocal(merged.db);
  queuePersist();
}

async function persist(attempt = 0) {
  if (!database || attempt > 3) return;
  try {
    let db = snap.db;
    const storedRev =
      ((await database.get("kv", "stateRev")) as number | undefined) ?? 0;
    const stored = await database.get("kv", "state");
    if (isValidDb(stored) && storedRev !== tabRev && idbBase) {
      const merged = reconcile(
        idbBase,
        db,
        collapseInboxes(withPlan(stored)),
        getQuiet()
      );
      recordConflicts(merged.conflicts);
      db = merged.db;
      const synced = noteLocal(db) ?? db;
      db = synced;
    }
    const tx = database.transaction("kv", "readwrite");
    const current =
      ((await tx.store.get("stateRev")) as number | undefined) ?? 0;
    if (current !== storedRev) {
      tx.abort();
      return persist(attempt + 1);
    }
    await tx.store.put(db, "state");
    await tx.store.put(current + 1, "stateRev");
    await tx.store.put(snap.activity, "activity");
    await tx.store.put(
      { open: getConflicts(), quiet: getQuiet() },
      "conflicts"
    );
    await tx.done;
    tabRev = current + 1;
    idbBase = db;
    peer?.postMessage({ rev: tabRev });
    if (fingerprint(db) !== fingerprint(snap.db)) {
      snap = { ...snap, db, past: [], future: [] };
      emit();
    }
    if (snap.persistError) {
      snap = { ...snap, persistError: null };
      emit();
    }
  } catch (error) {
    snap = {
      ...snap,
      persistError: error instanceof Error ? error.message : "Uložení selhalo.",
    };
    emit();
  }
}

let loading: Promise<void> | null = null;

export function loadStore() {
  loading ??= (async () => {
    try {
      database = await openDB("ukoly", 1, {
        upgrade(next) {
          next.createObjectStore("kv");
        },
      });
      const stored = await database.get("kv", "state");
      const storedActivity = await database.get("kv", "activity");
      const local = isValidDb(stored)
        ? collapseInboxes(withPlan(stored))
        : null;
      const storedRev =
        ((await database.get("kv", "stateRev")) as number | undefined) ?? 0;
      tabRev = storedRev;
      idbBase = local;
      const savedConflicts = (await database.get("kv", "conflicts")) as
        | { open?: SyncConflict[]; quiet?: ReturnType<typeof getQuiet> }
        | undefined;
      if (savedConflicts && Array.isArray(savedConflicts.open))
        hydrateConflicts(savedConflicts.open, savedConflicts.quiet ?? []);
      snap = {
        ...snap,
        ready: true,
        db: local ?? freshDb(runtime()),
        activity: readActivity(storedActivity),
        memoryOnly: false,
      };
      emit();
      seedSyncLocal(snap.db);
      try {
        await startSync(
          () => snap.db,
          (incoming) => {
            if (isUntouched(snap.db)) {
              adoptSync(incoming);
              if (fingerprint(incoming) === fingerprint(snap.db)) return;
              snap = { ...snap, db: incoming, past: [], future: [] };
              emit();
              void persist();
              promoteLastReminders();
              return;
            }
            const merged = noteLocal(snap.db);
            if (!merged || fingerprint(merged) === fingerprint(snap.db)) return;
            snap = { ...snap, db: merged, past: [], future: [] };
            emit();
            void persist();
            promoteLastReminders();
          }
        );
      } catch (error) {
        snap = {
          ...snap,
          persistError:
            error instanceof Error
              ? error.message
              : "Synchronizace se nepovedla.",
        };
        emit();
      }
      promoteLastReminders();
      return;
    } catch {
      snap = {
        ...snap,
        ready: true,
        memoryOnly: true,
        db: freshDb(runtime()),
        activity: [],
      };
    }
    emit();
    promoteLastReminders();
  })();
  return loading;
}
