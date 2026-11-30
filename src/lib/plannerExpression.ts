type Block = { core_category: string; modifiers: string[]; intent?: string; filters: { geo_tier?: string; age_bucket?: string; gender?: string } };
type Node = { type: "BLOCK"; block: Block } | { type: "GROUP"; operator: "AND" | "OR" | "EXCLUDE"; children: Node[]; group_modifiers: string[]; filters: Block["filters"] };
const CATEGORIES: Record<string, [string, string]> = {
  "Beauty / Skincare": ["beauty skincare", "beauty"], "Fashion & Apparel": ["fashion apparel", "apparel"],
  "SUV / Auto": ["suv auto", "auto"], "Two Wheeler": ["two wheeler", "auto"],
  "Grocery / Quick Commerce": ["quick commerce", "grocery_retail"], "Snacks & Packaged Food": ["snacks packaged food", "snacks"],
  "Finance / Credit": ["finance credit", "finance"], "Payments / UPI": ["upi payments", "payments"],
  "Travel": ["travel", "travel"], "College Students": ["college student", "education"],
  "Devices & Electronics": ["devices electronics", "electronics"], "Digital & Apps": ["digital apps", "entertainment"],
  "Home & Living": ["home living", "home"], "Business / B2B": ["b2b business", "industrial"],
};

/** Compile supported editor shapes directly; never fall back to the local sizing engine. */
export function compilePlannerExpression(node: Node) {
  const blocks = node.type === "BLOCK" ? [node.block] : node.children.flatMap((child) => child.type === "BLOCK" ? [child.block] : []);
  if (node.type === "GROUP" && blocks.length !== node.children.length) throw new Error("Nested groups need scoped intersection data. Plan each group separately in Search Audience.");
  if (!blocks.length) throw new Error("Select at least one audience block.");
  if (node.type === "GROUP" && node.operator === "EXCLUDE" && blocks.length !== 2) throw new Error("Use exactly two blocks for an exclusion: included audience and excluded audience.");
  const global = node.type === "GROUP" ? node.filters : {};
  const merged = blocks.map((block) => {
    const filters = { ...global };
    for (const key of ["geo_tier", "age_bucket", "gender"] as const) {
      if (filters[key] && block.filters[key] && filters[key] !== block.filters[key]) throw new Error("The block and group filters conflict. No broader audience is substituted.");
      if (block.filters[key]) filters[key] = block.filters[key];
    }
    return filters;
  });
  if (new Set(merged.map((filters) => JSON.stringify([filters.geo_tier, filters.age_bucket, filters.gender]))).size > 1) throw new Error("These blocks have different filters. Plan each separately to avoid applying one audience’s restrictions to another.");
  const canonical = (block: Block) => {
    const entry = CATEGORIES[block.core_category];
    if (!entry) throw new Error("This category is not supported by the live planner.");
    return { canonical: [entry[0], block.intent].filter(Boolean).join(" "), family: entry[1] };
  };
  const excluded = node.type === "GROUP" && node.operator === "EXCLUDE";
  if (excluded && (blocks[1].modifiers.length || blocks[1].intent)) throw new Error("A modified exclusion requires a scoped exclusion plan. Plan it separately.");
  const included = excluded ? blocks.slice(0, 1) : blocks;
  const join = node.type === "GROUP" && node.operator === "AND" ? "AND" : "OR";
  const anchors = included.map((block, index) => ({ ...canonical(block), id: `a${index + 1}`, role: index ? join.toLowerCase() : "primary", tokens: [canonical(block).canonical], group: join === "OR" ? index : 0 }));
  const unsupported = blocks.find((block) => block.modifiers.some((modifier) => ["frequent", "new", "value seeking"].includes(modifier)));
  if (unsupported) throw new Error("Frequency, new-user and value-seeking modifiers need supported source definitions. No arbitrary multiplier is substituted.");
  const commonMods = node.type === "GROUP" ? node.group_modifiers : [];
  if (commonMods.some((modifier) => ["frequent", "new", "value seeking"].includes(modifier))) throw new Error("This group modifier needs a supported source definition.");
  const filters = merged[0];
  if (["47-52", "52+", "Others"].includes(filters.age_bucket || "")) throw new Error("The live catalogue has only a combined 47+ band and no measured cut for this selected age bucket. Choose a supported age band.");
  return {
    join, anchors,
    modifiers: included.flatMap((block, index) => [...new Set([...commonMods, ...block.modifiers])].map((token) => ({ token, op: "PREFER_ROW_ELSE_SCALE", applies_to: [`a${index + 1}`] }))),
    dimensions: { geo_tier: filters.geo_tier ? [filters.geo_tier] : [], age_bucket: filters.age_bucket ? [filters.age_bucket] : [], gender_bucket: filters.gender ? [filters.gender] : [], city: null, region: null, above_age: null },
    exclusions: excluded ? [canonical(blocks[1]).canonical] : [], mode: "expected", refuse: { flag: false, reason: null },
  };
}