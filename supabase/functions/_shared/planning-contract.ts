import { z } from "https://deno.land/x/zod@v3.23.8/mod.ts";

export const dimensionsSchema = z.object({
  geo_tier: z.array(z.enum(["Metro", "Tier 1", "Tier 2", "Tier 3"])).max(4).default([]),
  age_bucket: z.array(z.enum(["Less than 22", "23-28", "29-34", "35-40", "41-46", "47+"])).max(6).default([]),
  gender_bucket: z.array(z.enum(["Female", "Male", "Others"])).max(3).default([]),
  city: z.string().max(100).nullable().default(null),
  region: z.string().max(100).nullable().default(null),
  above_age: z.number().int().min(0).max(120).nullable().default(null),
});
export const irSchema = z.object({
  join: z.enum(["AND", "OR"]),
  anchors: z.array(z.object({
    id: z.string().max(20), canonical: z.string().min(1).max(180),
    family: z.string().regex(/^[a-z_]+$/).max(80),
    role: z.enum(["primary", "and", "or", "exclude"]),
    tokens: z.array(z.string().max(180)).max(12), group: z.number().int().min(0).max(12).optional(),
  })).min(1).max(12),
  modifiers: z.array(z.object({
    token: z.string().min(1).max(80), op: z.string().max(80),
    param: z.number().min(0).max(1).nullable().optional(),
    applies_to: z.array(z.string().max(20)).max(12).optional(),
  })).max(20).default([]),
  dimensions: dimensionsSchema,
  exclusions: z.array(z.string().min(1).max(180)).max(12).default([]),
  mode: z.enum(["conservative", "expected", "aggressive"]).default("expected"),
  refuse: z.object({ flag: z.boolean(), reason: z.string().max(600).nullable().default(null) }),
});
export const requestSchema = z.object({
  brief: z.string().trim().min(1).max(2000).optional(), query_ir: irSchema.optional(),
  filters: z.object({
    geo_tier: dimensionsSchema.shape.geo_tier,
    age_bucket: dimensionsSchema.shape.age_bucket,
    gender_bucket: dimensionsSchema.shape.gender_bucket,
  }).optional(),
  evidence: z.enum(["actual", "intent"]).nullable().optional(),
  disabled_ids: z.array(z.string().min(1).max(160)).max(800).optional(),
  extra_ids: z.array(z.string().min(1).max(160)).max(100).optional(),
  baseline: z.object({ people_reach: z.number().nonnegative(), actual_people: z.number().nonnegative(), intent_people: z.number().nonnegative() }).nullable().optional(),
}).refine((body) => body.brief || body.query_ir, "brief or query_ir required");

export type Dimensions = z.infer<typeof dimensionsSchema>;

/** Empty selections mean no additional restriction, never deletion of the brief's filters. */
export function restrictDimensions(base: Dimensions, filters: Partial<Dimensions>) {
  let empty = false;
  const intersect = <T extends string>(original: T[], requested: T[] = []): T[] => {
    const value = requested.length && original.length ? original.filter((x) => requested.includes(x)) : requested.length ? requested : original;
    if (requested.length && original.length && !value.length) empty = true;
    return value;
  };
  const out = { ...base, geo_tier: intersect(base.geo_tier, filters.geo_tier), age_bucket: intersect(base.age_bucket, filters.age_bucket), gender_bucket: intersect(base.gender_bucket, filters.gender_bucket) };
  return { dimensions: out, empty };
}

/** No city-to-tier substitution: a Metro is not a city or a region. */
export function unsupportedScope(d: Dimensions): string | null {
  if (d.city || d.region) return `The catalogue has geo-tier splits, but no verified ${d.city ? "city" : "regional"} breakdown for ${d.city || d.region}. No broader audience is substituted.`;
  return null;
}

/** Fraction above an age threshold; partial buckets are explicitly modelled, not measured. */
export function ageWeight(bucket: string, above: number | null): number {
  if (above == null) return 1;
  const ranges: Record<string, [number, number]> = {
    "Less than 22": [18, 23], "23-28": [23, 29], "29-34": [29, 35],
    "35-40": [35, 41], "41-46": [41, 47],
  };
  if (bucket === "47+") return above < 47 ? 1 : 0; // open-ended bucket cannot support a partial cut
  const bounds = ranges[bucket];
  if (!bounds) return 0;
  return Math.min(1, Math.max(0, (bounds[1] - Math.max(bounds[0], above + 1)) / (bounds[1] - bounds[0])));
}

export function validateOutput(total: number, actual: number, intent: number, population: number, splits: number[][]): string[] {
  const errors: string[] = [];
  if (![total, actual, intent, population].every(Number.isFinite)) errors.push("Non-finite reach");
  if (total < 0 || total > population + 1 || actual < 0 || intent < 0 || actual > total + 1 || intent > total + 1) errors.push("Reach bounds inconsistent");
  if (total > actual + intent + 1) errors.push("Evidence union inconsistent");
  for (const shares of splits) {
    if (shares.some((x) => !Number.isFinite(x) || x < 0 || x > 1)) errors.push("Invalid demographic share");
    if (shares.length && Math.abs(shares.reduce((s, x) => s + x, 0) - 1) > 0.002) errors.push("Demographic shares do not reconcile");
  }
  return errors;
}