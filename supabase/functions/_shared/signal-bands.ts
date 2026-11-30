export type Band = { key: string; lo: number; hi: number };

export function bandOf(name: string): Band | null {
  const raw = name.toLowerCase();
  if (/\b(home|house|property|flat|apartment|loan|emi|price|spend|basket|aov|value)\b/.test(raw)) return null;
  // Only documented demographic variables, never an arbitrary numeric product name.
  const key = /\bincome\b/.test(raw) ? "income" : /\b(age|years?|yrs?)\b/.test(raw) ? "age" : null;
  if (!key) return null;
  const range = raw.match(/(\d+(?:\.\d+)?)\s*(?:[–—-]|\bto\b)\s*(\d+(?:\.\d+)?)/);
  if (range && Number(range[1]) < Number(range[2])) return { key, lo: Number(range[1]), hi: Number(range[2]) };
  const open = raw.match(/(\d+(?:\.\d+)?)\s*\+/) || (/\b(very high|above|more than|greater than|over)\b/.test(raw) ? raw.match(/(\d+(?:\.\d+)?)/) : null);
  return open ? { key, lo: Number(open[1]), hi: Infinity } : null;
}

export function mergeExclusiveBands<T extends { partner: string; name: string; vol: number }>(items: T[]): T[] {
  const groups = new Map<string, Array<{ item: T; band: Band }>>();
  const out: T[] = [];
  for (const item of items) {
    const band = bandOf(item.name);
    if (!band) { out.push(item); continue; }
    const key = `${item.partner}::${band.key}`;
    groups.set(key, [...(groups.get(key) || []), { item, band }]);
  }
  for (const group of groups.values()) {
    const sorted = group.sort((a, b) => a.band.lo - b.band.lo || b.band.hi - a.band.hi);
    // A containing band absorbs its children. Partial overlaps are not guessed.
    const roots = sorted.filter((x, i) => !sorted.some((y, j) => j < i && y.band.lo <= x.band.lo && y.band.hi >= x.band.hi));
    if (roots.some((x, i) => i > 0 && x.band.lo < roots[i - 1].band.hi)) {
      out.push(...roots.map((x) => x.item)); continue;
    }
    const largest = [...roots].sort((a, b) => b.item.vol - a.item.vol)[0];
    if (largest) out.push({ ...largest.item, vol: roots.reduce((sum, x) => sum + x.item.vol, 0) });
  }
  return out;
}