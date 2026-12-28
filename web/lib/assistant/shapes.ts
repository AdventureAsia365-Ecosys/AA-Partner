// web/lib/assistant/shapes.ts
// AA-704 — the checked values a look-up result may hold. A mapper (lib/assistant/tools.ts) builds a new object from
// named fields, and each field passes one of these: a value that does not fit is left out, never guessed and never sent
// as it came. The API cuts the same shapes again (api/app/assistant/tools.py).

export type Rec = Record<string, unknown>;
/** The value to send, or undefined = leave the field out. */
export type Shape = (v: unknown) => unknown;

const CODE = /^[a-z][a-z0-9_]{0,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T[0-9:.+Z-]{5,30}$/;
const MONEY = /^-?\d{1,12}(?:\.\d{1,4})?$/;
const CURRENCY = /^[A-Z]{3}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const matching =
  (pattern: RegExp): Shape =>
  (v) =>
    typeof v === "string" && pattern.test(v) ? v : undefined;

export const code = matching(CODE);
export const day = matching(DAY);
export const moment = matching(MOMENT);
export const money = matching(MONEY);
export const currency = matching(CURRENCY);
export const uuid = matching(UUID);
export const dayOrMoment: Shape = (v) => day(v) ?? moment(v);
export const flag: Shape = (v) => (typeof v === "boolean" ? v : undefined);
export const number: Shape = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function count(v: unknown): number | undefined {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/** Text cut by code points, so a cut never leaves half a character (the API refuses such JSON). */
export const text =
  (limit: number): Shape =>
  (v) =>
    typeof v === "string" && v.trim() ? [...v].slice(0, limit).join("") : undefined;

export function rec(v: unknown): Rec | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Rec) : null;
}

export function list(v: unknown): unknown[] | undefined {
  return Array.isArray(v) ? v : undefined;
}

/** The items that are codes; undefined when the value is not a list. */
export function codes(v: unknown): string[] | undefined {
  return list(v)?.filter((x): x is string => code(x) !== undefined);
}

/** A new object with the fields that have a value. */
export function compact(fields: Rec): Rec {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
}

/** A new object with only the named fields of `raw`, each through its shape. */
export function take(raw: Rec, shapes: Record<string, Shape>): Rec {
  return compact(Object.fromEntries(Object.entries(shapes).map(([k, shape]) => [k, shape(raw[k])])));
}

/** The sum of the counts, or undefined when there is none or one is not a count (never a partial total). */
export function sum(values: readonly unknown[]): number | undefined {
  const counts = values.map(count);
  if (counts.length === 0 || counts.some((n) => n === undefined)) return undefined;
  return (counts as number[]).reduce((a, b) => a + b, 0);
}
