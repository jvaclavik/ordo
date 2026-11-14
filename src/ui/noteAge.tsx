import { useSyncExternalStore } from "react";
import { exactTime, timeAgo } from "../domain/ago.ts";

// One choice for every card: "před 3 dny" or the exact date. Clicking any
// card's label flips all of them, and the choice survives a reload.
const KEY = "ordo-note-age";
const listeners = new Set<() => void>();

function readExact(): boolean {
  try {
    return localStorage.getItem(KEY) === "exact";
  } catch {
    return false;
  }
}

let exact = typeof window === "undefined" ? false : readExact();
let minute = Date.now();
let ticker = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1)
    ticker = window.setInterval(() => {
      minute = Date.now();
      for (const each of listeners) each();
    }, 60_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.clearInterval(ticker);
  };
}

function toggle() {
  exact = !exact;
  try {
    localStorage.setItem(KEY, exact ? "exact" : "ago");
  } catch {
    // The choice still applies until reload.
  }
  for (const listener of listeners) listener();
}

export function NoteAge({ at }: { at: string }) {
  const showExact = useSyncExternalStore(subscribe, () => exact, () => false);
  const now = new Date(useSyncExternalStore(subscribe, () => minute, () => minute));
  const ago = timeAgo(at, now);
  const full = exactTime(at, now);
  if (!ago) return null;
  return (
    <button
      type="button"
      data-note-age=""
      className="note-age min-w-0 truncate px-0.5 tabular-nums"
      title={showExact ? `Upraveno ${ago}` : `Upraveno ${full}`}
      aria-label={`Upraveno ${showExact ? full : ago}. Přepnout zobrazení času`}
      onClick={toggle}
    >
      {showExact ? full : ago}
    </button>
  );
}
