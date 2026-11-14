import { dateKey, parseDateKey } from "./dates.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `před ${one}` : `před ${count} ${many}`;
}

function calendarDays(from: Date, to: Date): number {
  const start = parseDateKey(dateKey(from)).getTime();
  const end = parseDateKey(dateKey(to)).getTime();
  return Math.round((end - start) / (24 * HOUR));
}

// "před 3 dny" style age of a moment, counted in local calendar days once it
// is not from today.
export function timeAgo(at: string, now: Date = new Date()): string {
  const then = new Date(at);
  if (Number.isNaN(then.getTime())) return "";
  const diff = now.getTime() - then.getTime();
  const days = calendarDays(then, now);
  if (days <= 0) {
    if (diff < MINUTE) return "právě teď";
    if (diff < HOUR) return plural(Math.floor(diff / MINUTE), "minutou", "minutami");
    return plural(Math.floor(diff / HOUR), "hodinou", "hodinami");
  }
  if (days === 1) return "včera";
  if (days < 7) return `před ${days} dny`;
  if (days < 30) return plural(Math.floor(days / 7), "týdnem", "týdny");
  if (days < 365) return plural(Math.floor(days / 30), "měsícem", "měsíci");
  return plural(Math.floor(days / 365), "rokem", "lety");
}

// The exact moment, year only when it is not this year.
export function exactTime(at: string, now: Date = new Date()): string {
  const then = new Date(at);
  if (Number.isNaN(then.getTime())) return "";
  const day = then.toLocaleDateString("cs-CZ", {
    day: "numeric",
    month: "numeric",
    ...(then.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
  const time = then.toLocaleTimeString("cs-CZ", { hour: "numeric", minute: "2-digit" });
  return `${day} ${time}`;
}
