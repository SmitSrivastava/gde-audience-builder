import { assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { compilePlannerExpression } from "../../../src/lib/plannerExpression.ts";
const block = (category: string, gender?: string) => ({ type: "BLOCK" as const, block: { core_category: category, filters: { gender }, modifiers: [] } });
Deno.test("editor retains AND and per-block modifiers through the live planner", () => {
  const plan = compilePlannerExpression({ type: "GROUP", operator: "AND", children: [block("College Students"), block("Travel")], group_modifiers: [], filters: {} });
  assertEquals(plan.join, "AND");
  assertEquals(plan.anchors.map((a) => a.canonical), ["college student", "travel"]);
});
Deno.test("editor does not globalize Female and Male filters from different OR pieces", () => {
  assertThrows(() => compilePlannerExpression({ type: "GROUP", operator: "OR", children: [block("Travel", "Female"), block("Travel", "Male")], group_modifiers: [], filters: {} }));
});
Deno.test("editor does not expand a 52+ age request to all 47+ people", () => {
  assertThrows(() => compilePlannerExpression({ type: "BLOCK", block: { core_category: "Travel", filters: { age_bucket: "52+" }, modifiers: [] } }));
});