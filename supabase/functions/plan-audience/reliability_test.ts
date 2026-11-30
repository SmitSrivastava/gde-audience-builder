import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ageWeight, dimensionsSchema, restrictDimensions, unsupportedScope, validateOutput, requestSchema } from "../_shared/planning-contract.ts";
import { mergeExclusiveBands, bandOf } from "../_shared/signal-bands.ts";
import { conceptReach } from "../_shared/audience-algebra.ts";
import { sourceCells } from "../_shared/source-demographics.ts";
import { incomeInterval, incomeBandIncluded } from "../_shared/income-constraint.ts";

Deno.test("clearing page filters retains the Female restriction in the brief", () => {
  const base = dimensionsSchema.parse({ gender_bucket: ["Female"] });
  assertEquals(restrictDimensions(base, { gender_bucket: [] }).dimensions.gender_bucket, ["Female"]);
});
Deno.test("contradictory Female and Male filters never become an unrestricted audience", () => {
  assertEquals(restrictDimensions(dimensionsSchema.parse({ gender_bucket: ["Female"] }), { gender_bucket: ["Male"] }).empty, true);
});
Deno.test("a named South India region cannot be substituted with national or tier data", () => {
  assertEquals(unsupportedScope(dimensionsSchema.parse({ region: "South India" })), "The catalogue has geo-tier splits, but no verified regional breakdown for South India. No broader audience is substituted.");
});
Deno.test("Bengaluru city cannot be substituted with all Metro residents", () => {
  assertEquals(unsupportedScope(dimensionsSchema.parse({ city: "Bengaluru" })), "The catalogue has geo-tier splits, but no verified city breakdown for Bengaluru. No broader audience is substituted.");
});
Deno.test("income 20-50 plus 50+ uses SUM, not nesting or rho", () => {
  const bands = mergeExclusiveBands([
    { partner: "Segumento", name: "High (20-50 Lacs) | Income", vol: 22.8 },
    { partner: "Segumento", name: "Very High (50 Lacs) | Income", vol: 10.9 },
  ]);
  assertEquals(Math.round(bands[0].vol * 10) / 10, 33.7);
});
Deno.test("income bands remain additive when they are separate OR operands", () => {
  assertEquals(conceptReach("High (20-50 Lacs) | Income", "Very High (50 Lacs) | Income", 22.8, 10.9, 100, 0.85).union, 33.7);
});
Deno.test("contained numeric ranges nest rather than sum", () => {
  assertEquals(mergeExclusiveBands([{ partner: "p", name: "20-50 | Income", vol: 22.8 }, { partner: "p", name: "30-40 | Income", vol: 5 }])[0].vol, 22.8);
});
Deno.test("an inconsistent child band is blocked rather than capped silently", () => {
  assertThrows(() => conceptReach("20-50 | Income", "30-40 | Income", 5, 22.8, 100, 0.5));
});
Deno.test("property price bands are never treated as salary partitions", () => {
  assertEquals(bandOf("Home 20-30 Lakhs | Ownership"), null);
});
Deno.test("identical OR and AND cohorts do not gain or lose people", () => {
  const b = conceptReach("skincare", "skincare", 40, 40, 100, 0.12);
  assertEquals(b.union, 40);
  assertEquals(b.intersection, 40);
  assertEquals(b.difference, 0);
});
Deno.test("above 35 cannot keep all 29-34-year-olds", () => {
  assertEquals(ageWeight("29-34", 35), 0);
  assertEquals(ageWeight("35-40", 35), 5 / 6);
  assertEquals(ageWeight("41-46", 35), 1);
});
Deno.test("above 25 preserves the existing explicit partial-band approximation", () => {
  assertEquals(ageWeight("23-28", 25), 0.5);
});
Deno.test("non-finite reach and inconsistent charts cannot pass output validation", () => {
  assertEquals(validateOutput(NaN, 1, 1, 100, []).includes("Non-finite reach"), true);
  assertEquals(validateOutput(40, 30, 20, 100, [[0.7, 0.7]]), ["Demographic shares do not reconcile"]);
});
Deno.test("unknown dimensions are rejected rather than returning a national estimate", () => {
  assertEquals(requestSchema.safeParse({ brief: "skincare", filters: { geo_tier: ["South"] } }).success, false);
});

Deno.test("student charts use source percentages, not the shared 28+ template", () => {
  const cells = sourceCells({ master_signal_id: "student", volume: 1000, pct_metro: 0.2802, pct_tier1: 0.1623, pct_tier2: 0.2788, pct_tier3: 0.2787, pct_lt22: 0.49455, pct_23_28: 0.39861, pct_29_34: 0.08545, pct_35_40: 0.01426, pct_41_46: 0.00515, pct_47plus: 0.00198, pct_female: 0.3777, pct_male: 0.5815, pct_others: 0.0408 });
  const youth = cells.filter((c) => ["Less than 22", "23-28"].includes(c.age_bucket)).reduce((sum, c) => sum + c.volume, 0);
  assertEquals(Math.round(youth), 893);
  assertEquals(Math.round(cells.reduce((sum, c) => sum + c.volume, 0)), 1000);
});
Deno.test("two cohorts retain distinct source age profiles", () => {
  const common = { master_signal_id: "x", volume: 100, pct_metro: 1, pct_tier1: 0, pct_tier2: 0, pct_tier3: 0, pct_female: 1, pct_male: 0, pct_others: 0, pct_lt22: 0, pct_23_28: 0, pct_29_34: 0, pct_35_40: 0, pct_41_46: 0, pct_47plus: 0 };
  const young = sourceCells({ ...common, pct_lt22: 1 });
  const adult = sourceCells({ ...common, pct_35_40: 1 });
  assertEquals(young.find((c) => c.volume > 0)?.age_bucket, "Less than 22");
  assertEquals(adult.find((c) => c.volume > 0)?.age_bucket, "35-40");
});
Deno.test("missing source percentages never fall back to a generic distribution", () => {
  assertThrows(() => sourceCells({ master_signal_id: "missing", volume: 100 }));
});

Deno.test("more than 20 LPA excludes Mid and keeps both higher bands", () => {
  const interval = incomeInterval("income more than 20 lacs");
  assertEquals(interval, [20, Infinity]);
  if (!interval) throw new Error("Missing interval");
  assertEquals(incomeBandIncluded("Mid (5-20 Lacs) | Income", interval), false);
  assertEquals(incomeBandIncluded("High (20-50 Lacs) | Income", interval), true);
  assertEquals(incomeBandIncluded("Very High (50 Lacs) | Income", interval), true);
  assertEquals(incomeBandIncluded("Home 20-30 Lakhs | Ownership", interval), false);
});
Deno.test("income 20-50 does not accidentally become income above 50", () => {
  assertEquals(incomeInterval("income 20-50 lacs"), [20, 50]);
  assertEquals(incomeBandIncluded("High (20-50 Lacs) | Income", [20, 50]), true);
  assertEquals(incomeBandIncluded("Very High (50 Lacs) | Income", [20, 50]), false);
});
Deno.test("income above 30 refuses an unmeasured partial 20-50 band", () => {
  assertThrows(() => incomeBandIncluded("High (20-50 Lacs) | Income", [30, Infinity]));
});