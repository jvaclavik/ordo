import { describe, expect, it } from "vitest";
import { freshDb } from "../domain/reduce.ts";
import {
  canon,
  collapseInboxes,
  dbFromRows,
  fingerprint,
  isUntouched,
  mergeLatest,
  preserveUnseen,
  reconcile,
  rowsFromDb,
} from "./syncMap.ts";

function ctx() {
  let n = 0;
  return {
    now: "2026-10-18T08:00:00.000Z",
    today: "2026-10-18",
    id: () => `id${n++}`,
  };
}

describe("synchronizace", () => {
  it("čerstvou databázi nepovažuje za data k odeslání", () => {
    expect(isUntouched(freshDb(ctx()))).toBe(true);
  });

  it("řádek se složí zpátky do stejných dat", () => {
    const db = freshDb(ctx());
    db.items.push({
      ...db.statuses[0]!,
      id: "task1",
      folderId: db.folders[0]!.id,
      type: "task",
      title: "Brát lék",
      body: null,
      statusId: db.statuses[0]!.id,
      priority: null,
      assigneeId: null,
      dueAt: "2026-10-17",
      dueHasTime: false,
      plannedFor: "2026-10-17",
      planUntil: null,
      place: null,
      origin: null,
      spot: null,
      amount: null,
      variableSymbol: null,
      parentItemId: null,
      seriesId: null,
      recurrenceFreq: null,
      recurrenceInterval: null,
      recurrenceWeekdays: null,
      recurrenceUntil: null,
      pristine: false,
      sortOrder: "a0",
      dayOrder: null,
      ganttOrder: null,
      color: null,
      pinX: null,
      pinY: null,
      pinZ: null,
      pinW: null,
      pinH: null,
      paper: null,
      isPinned: false,
      isArchived: false,
      editedAt: null,
    });
    const back = dbFromRows(rowsFromDb(db));
    expect(back && fingerprint(back)).toBe(fingerprint(db));
  });

  it("složí druhé Nezařazené do staršího a přenese jeho úkol", () => {
    const db = freshDb(ctx());
    const keep = db.folders[0]!;
    const todo = db.statuses[0]!;
    db.folders.push({
      ...keep,
      id: "inbox2",
      createdAt: "2026-10-18T09:00:00.000Z",
    });
    db.statuses.push({ ...todo, id: "todo2", folderId: "inbox2" });
    db.items.push({
      ...todo,
      id: "task1",
      folderId: keep.id,
      type: "task",
      title: "původní",
      body: null,
      statusId: todo.id,
      priority: null,
      assigneeId: null,
      dueAt: null,
      dueHasTime: false,
      plannedFor: null,
      planUntil: null,
      place: null,
      origin: null,
      spot: null,
      amount: null,
      variableSymbol: null,
      parentItemId: null,
      seriesId: null,
      recurrenceFreq: null,
      recurrenceInterval: null,
      recurrenceWeekdays: null,
      recurrenceUntil: null,
      pristine: false,
      sortOrder: "a0",
      dayOrder: null,
      ganttOrder: null,
      color: null,
      pinX: null,
      pinY: null,
      pinZ: null,
      pinW: null,
      pinH: null,
      paper: null,
      isPinned: false,
      isArchived: false,
      editedAt: null,
    });
    db.items.push({
      ...todo,
      id: "task2",
      folderId: "inbox2",
      type: "task",
      title: "ze druhého telefonu",
      body: null,
      statusId: "todo2",
      priority: null,
      assigneeId: null,
      dueAt: null,
      dueHasTime: false,
      plannedFor: null,
      planUntil: null,
      place: null,
      origin: null,
      spot: null,
      amount: null,
      variableSymbol: null,
      parentItemId: null,
      seriesId: null,
      recurrenceFreq: null,
      recurrenceInterval: null,
      recurrenceWeekdays: null,
      recurrenceUntil: null,
      pristine: false,
      sortOrder: "a0",
      dayOrder: null,
      ganttOrder: null,
      color: null,
      pinX: null,
      pinY: null,
      pinZ: null,
      pinW: null,
      pinH: null,
      paper: null,
      isPinned: false,
      isArchived: false,
      editedAt: null,
    });
    const collapsed = collapseInboxes(db);
    expect(
      collapsed.folders
        .filter((folder) => !folder.isDeleted && folder.system === "inbox")
        .map((folder) => folder.id)
    ).toEqual([keep.id]);
    expect(collapsed.items.find((item) => item.id === "task2")).toMatchObject({
      folderId: keep.id,
      statusId: todo.id,
    });
    expect(
      collapsed.folders.find((folder) => folder.id === "inbox2")?.isDeleted
    ).toBe(true);
  });

  it("při spojení vyhraje novější úprava a nový úkol zůstane", () => {
    const remote = freshDb(ctx());
    const local = structuredClone(remote);
    const folder = local.folders[0]!;
    folder.name = "Přejmenováno";
    folder.updatedAt = "2026-10-18T12:00:00.000Z";
    const created = structuredClone(remote.folders[0]!);
    created.id = "dalsi";
    created.name = "Z offline";
    created.system = null;
    local.folders.push(created);
    const remoteOnly = structuredClone(remote.statuses[0]!);
    remoteOnly.id = "stav-remote";
    remote.statuses.push(remoteOnly);

    const merged = mergeLatest(remote, local);
    expect(merged.folders.find((entry) => entry.id === folder.id)?.name).toBe(
      "Přejmenováno"
    );
    expect(merged.folders.some((entry) => entry.id === "dalsi")).toBe(true);
    expect(merged.statuses.some((entry) => entry.id === "stav-remote")).toBe(
      true
    );

    const older = structuredClone(local);
    older.folders[0]!.name = "Stará";
    older.folders[0]!.updatedAt = "2026-10-18T07:00:00.000Z";
    expect(
      mergeLatest(remote, older).folders.find((entry) => entry.id === folder.id)
        ?.name
    ).toBe(remote.folders[0]!.name);
  });

  it("sloučí různá pole a kolizi nahlásí, aniž by jednu verzi zahodil", () => {
    const base = freshDb(ctx());
    const local = structuredClone(base);
    const remote = structuredClone(base);
    local.folders[0]!.name = "Z tohohle okna";
    local.folders[0]!.updatedAt = "2026-10-18T12:00:00.000Z";
    remote.folders[0]!.color = "c2";
    remote.folders[0]!.updatedAt = "2026-10-18T12:05:00.000Z";
    const merged = reconcile(base, local, remote);
    expect(merged.conflicts).toEqual([]);
    expect(merged.db.folders[0]).toMatchObject({
      name: "Z tohohle okna",
      color: "c2",
    });

    const clashLocal = structuredClone(base);
    const clashRemote = structuredClone(base);
    clashLocal.folders[0]!.name = "Moje";
    clashRemote.folders[0]!.name = "Jejich";
    const clash = reconcile(base, clashLocal, clashRemote);
    expect(clash.db.folders[0]?.name).toBe("Moje");
    expect(clash.conflicts).toHaveLength(1);
    expect(clash.conflicts[0]?.fields).toEqual(["name"]);
    expect(clash.conflicts[0]?.theirs && JSON.parse(clash.conflicts[0].theirs).name).toBe(
      "Jejich"
    );
  });

  it("novou položku z druhého okna nenechá zmizet a smazání proti úpravě podrží", () => {
    const base = freshDb(ctx());
    const local = structuredClone(base);
    const remote = structuredClone(base);
    const extra = structuredClone(base.folders[0]!);
    extra.id = "navic";
    extra.name = "Z druhého okna";
    extra.system = null;
    remote.folders.push(extra);
    const kept = preserveUnseen(base, local, remote);
    const merged = reconcile(base, kept, remote);
    expect(merged.db.folders.some((folder) => folder.id === "navic")).toBe(true);
    expect(merged.conflicts).toEqual([]);

    const edited = structuredClone(base);
    edited.folders[0]!.name = "Rozepsané";
    const dropped = structuredClone(base);
    dropped.folders = dropped.folders.filter((folder) => folder.id !== base.folders[0]!.id);
    const conflict = reconcile(base, edited, dropped);
    expect(conflict.db.folders.some((folder) => folder.id === base.folders[0]!.id)).toBe(
      true
    );
    expect(conflict.conflicts[0]?.theirs).toBeNull();

    const removed = structuredClone(base);
    removed.folders[0]!.isDeleted = true;
    const renamed = structuredClone(base);
    renamed.folders[0]!.name = "Upravené jinde";
    const both = reconcile(base, removed, renamed);
    expect(both.db.folders[0]?.isDeleted).toBe(false);
    expect(both.db.folders[0]?.name).toBe("Upravené jinde");
    expect(both.conflicts[0]?.fields).toContain("isDeleted");
  });

  it("omylem smazaný živý řádek vrátí a koš ne", () => {
    const db = freshDb(ctx());
    const folder = db.folders[0]!;
    const rows = rowsFromDb(db);
    const live = rows.find((row) => row.appId === folder.id)!;
    const workspace = rows.find((row) => row.kind === "workspace")!;
    const resurrected = dbFromRows([workspace, { ...live, deleted: true }]);
    expect(resurrected?.folders.some((entry) => entry.id === folder.id)).toBe(true);
    const trashed = dbFromRows([
      {
        ...live,
        deleted: true,
        payload: canon({ ...folder, isDeleted: true }),
      },
    ]);
    expect(trashed?.folders.some((entry) => entry.id === folder.id) ?? false).toBe(
      false
    );
  });
});
