import { z } from "zod";

export function isValidTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine(isValidTimeZone, "Invalid IANA time zone.");

/**
 * Extract an explicitly stated IANA time zone from a memory value or user
 * message. Natural-language locations such as "New York" are intentionally
 * not inferred because they can be ambiguous.
 */
export function extractTimeZone(text: string) {
  const candidates = text.matchAll(
    /(?<![A-Za-z0-9._+-])((?:UTC|GMT)|[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)+)(?![A-Za-z0-9._+/-])/gu
  );
  for (const match of candidates) {
    const candidate = match[1];
    if (candidate && isValidTimeZone(candidate)) return candidate;
  }
  return null;
}

export function getDateInTimeZone(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const map = new Map(parts.map((part) => [part.type, part.value]));
  return `${map.get("year")}-${map.get("month")}-${map.get("day")}`;
}

export function getRelativeDateInTimeZone(
  now: Date,
  timeZone: string,
  days: number
) {
  const current = getDateInTimeZone(now, timeZone);
  const [year, month, day] = current.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days, 12));
  return shifted.toISOString().slice(0, 10);
}
