import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  getConflicts,
  resolveConflict,
  subscribeConflicts,
} from "../data/conflicts.ts";
import { useUi } from "./state.tsx";
import { Button, Dialog } from "./ui.tsx";

function countCopy(count: number) {
  const tail = " Nic se nesmazalo.";
  if (count === 1) return `Jedna změna se sešla z více oken.${tail}`;
  if (count < 5) return `${count} změny se sešly z více oken.${tail}`;
  return `${count} změn se sešlo z více oken.${tail}`;
}

const fieldNames: Record<string, string> = {
  title: "titulek",
  body: "text",
  name: "název",
  isDeleted: "smazání",
  folderId: "složka",
  statusId: "stav",
  priority: "priorita",
  dueAt: "termín",
  plannedFor: "plán",
  color: "barva",
  icon: "ikona",
  assigneeId: "člověk",
};

function fieldList(fields: string[]) {
  const names = fields.map((field) => fieldNames[field] ?? field);
  return names.join(", ");
}

function preview(payload: string | null) {
  if (!payload) return "Smazáno";
  try {
    const value = JSON.parse(payload) as {
      title?: unknown;
      name?: unknown;
      body?: unknown;
      isDeleted?: unknown;
    };
    if (value.isDeleted === true) return "Smazáno";
    const title =
      typeof value.title === "string" && value.title.trim()
        ? value.title.trim()
        : typeof value.name === "string" && value.name.trim()
        ? value.name.trim()
        : "Bez názvu";
    const body =
      typeof value.body === "string"
        ? value.body.replace(/\s+/g, " ").trim().slice(0, 160)
        : "";
    return body ? `${title} — ${body}` : title;
  } catch {
    return "Nepodařilo se přečíst";
  }
}

export function SyncConflicts() {
  const conflicts = useSyncExternalStore(
    subscribeConflicts,
    getConflicts,
    getConflicts
  );
  const ui = useUi();
  const [open, setOpen] = useState(false);
  const told = useRef(0);
  useEffect(() => {
    if (conflicts.length <= told.current) {
      told.current = conflicts.length;
      return;
    }
    told.current = conflicts.length;
    ui.pushToast("Některé změny se sešly z více oken. Nic se nesmazalo.");
  }, [conflicts.length, ui]);
  if (conflicts.length === 0) return null;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-warn/15 px-3 py-2 text-sm">
        <p>{countCopy(conflicts.length)}</p>
        <Button tone="solid" onClick={() => setOpen(true)}>
          Vyřešit
        </Button>
      </div>
      {open && (
        <Dialog title="Kolize změn" onClose={() => setOpen(false)} wide>
          <p className="mb-4 text-sm text-muted">
            Stejná věc se změnila na dvou místech. Vyber, která verze má zůstat.
            Druhá se nezahodí, dokud se nerozhodneš.
          </p>
          <div className="grid gap-4">
            {conflicts.map((conflict) => (
              <section key={conflict.id} className="grid gap-2">
                <h3 className="text-sm font-medium">{conflict.label}</h3>
                <p className="text-xs text-muted">
                  Liší se: {fieldList(conflict.fields)}
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <p className="rounded-md bg-black/[0.04] px-3 py-2 text-sm dark:bg-white/[0.06]">
                    <span className="mb-1 block text-xs text-muted">
                      Tohle okno
                    </span>
                    {preview(conflict.mine)}
                  </p>
                  <p className="rounded-md bg-black/[0.04] px-3 py-2 text-sm dark:bg-white/[0.06]">
                    <span className="mb-1 block text-xs text-muted">
                      Jiné okno
                    </span>
                    {preview(conflict.theirs)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    tone="solid"
                    onClick={() => resolveConflict(conflict.id, "mine")}
                  >
                    Ponechat tuhle
                  </Button>
                  <Button
                    onClick={() => resolveConflict(conflict.id, "theirs")}
                  >
                    Ponechat druhou
                  </Button>
                  {conflict.mine && conflict.theirs && (
                    <Button
                      onClick={() => resolveConflict(conflict.id, "both")}
                    >
                      Ponechat obě
                    </Button>
                  )}
                </div>
              </section>
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}
