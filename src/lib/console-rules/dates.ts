// A copy of src/lib/dates.ts, made by scripts/sync-function-rules.mjs. Edit the original and run npm run sync:function-rules.
// Post, curiosity and List100 dates are YYYY-MM-DD strings in the author's calendar (Asia/Shanghai, UTC+8).

// A real calendar date written as YYYY-MM-DD: rejects 2026-02-30 and an unpadded 2026-12-9.
export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export const isoDateTime = (date: string) => `${date}T00:00:00+08:00`;
