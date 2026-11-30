import { bandOf } from "./signal-bands.ts";

export function incomeInterval(text: string): [number, number] | null {
  const range = text.match(/(?:between\s+)?(\d+(?:\.\d+)?)\s*(?:-|–|—|to|and)\s*(\d+(?:\.\d+)?)/i);
  if (range) return [Number(range[1]), Number(range[2])];
  const value = text.match(/(\d+(?:\.\d+)?)\s*(?:lakhs?|lacs?|lpa)/i);
  if (!value) return null;
  if (/\b(less than|below|under|up to|upto)\b/i.test(text)) return [0, Number(value[1])];
  if (/\b(more than|above|over|greater than|at least)\b/i.test(text) || /\d\s*\+/.test(text)) return [Number(value[1]), Infinity];
  throw new Error("An exact income value is not supported by aggregate income bands");
}

/** A straddling source band is unavailable, not a licence to include or omit its members arbitrarily. */
export function incomeBandIncluded(name: string, interval: [number, number]): boolean {
  const band = bandOf(name);
  if (!band || band.key !== "income") return false;
  const [lo, hi] = interval;
  if (band.hi <= lo || band.lo >= hi) return false;
  if (band.lo < lo || band.hi > hi) throw new Error("The requested income threshold cuts through a source band; a finer measured income split is required");
  return true;
}