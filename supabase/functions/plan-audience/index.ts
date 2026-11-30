// Supabase Edge Function: plan-audience
// Parse (Gemini) -> per-anchor embedding kNN match -> score (actual vs intent) -> cube splits.
// Input: { brief } | { query_ir } | { query_ir, filters } (filter slice, no re-parse)

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { CORS, embed } from "../_shared/vertex.ts";
import { canonicalAnchor, semanticIrKey } from "../_shared/query-normalization.ts";
import { booleanReach, conceptReach, capParts, reconcileUnion } from "../_shared/audience-algebra.ts";
import { requestSchema, irSchema, restrictDimensions, unsupportedScope, ageWeight, validateOutput } from "../_shared/planning-contract.ts";
import { incomeInterval, incomeBandIncluded } from "../_shared/income-constraint.ts";
import { DEMOGRAPHIC_COLUMNS, sourceCells } from "../_shared/source-demographics.ts";
import { mergeExclusiveBands } from "../_shared/signal-bands.ts";
import { selectEvidence, retrievalCategories, reviewOutput, REVIEW_VERSION } from "../_shared/evidence-review.ts";

function normBrief(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9+]+/g, " ").replace(/\s+/g, " ").trim();
}
async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Anchor = { id: string; canonical: string; family: string; role: string; tokens: string[]; group?: number };
type Modifier = { token: string; op: string; param?: number | null; applies_to?: string[] };
type IR = {
  join: "AND" | "OR";
  anchors: Anchor[];
  modifiers: Modifier[];
  dimensions: {
    geo_tier: string[];
    age_bucket: string[];
    gender_bucket: string[];
    city: string | null;
    region?: string | null;
    above_age: number | null;
  };
  exclusions?: string[];
  mode: "conservative" | "expected" | "aggressive";
  refuse: { flag: boolean; reason: string | null };
};

const AGE_ORDER = ["Less than 22", "23-28", "29-34", "35-40", "41-46", "47+"];
const PLATFORM_RE = /(quick[\s-]?commerce|q[\s-]?commerce|qcomm|instant delivery|zepto|blinkit|instamart)/i;
const ACTUAL_PARTNERS = new Set(["Zepto", "Pinelabs", "Razorpay"]);
const PREMIUM_GROUP = new Set(["premium","luxury","affluent","hni","highvalue","superpremium"]);
const ACTUAL_TEXT = /(transactor|spend|purchase|purchased|buyer|order|txn|basket|payment)/i;

function modeCol(mode: IR["mode"]) {
  if (mode === "conservative") return "rho_conservative";
  if (mode === "aggressive") return "rho_aggressive";
  return "rho_expected";
}
const squash = (s: unknown) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function round4(x: number) { return Math.round(x * 10000) / 10000; }

/* ------- anchor canonicalisation: same intent -> same retrieval text ------- */
const FILLER = new Set([
  "people","folks","users","user","audience","audiences","guys","crowd","group","groups",
  "consumers","customers","segment","segments","cohort","cohorts","base","types","type",
  "who","that","those","and","or","the","a","an","of","for","in","with","lovers","fans",
]);
const B2B_PARTNERS = new Set(["IndiaMart"]);
const INCOME_RE = /\b(income|salary|salaried|earning|lpa|lakhs?|lacs?)\b/i;
const B2B_RE = /(b2b|business|wholesale|supplier|suppliers|rfq|distributor|manufacturer|bulk|trade)/i;
function isB2BRow(r: any) {
  if (B2B_PARTNERS.has(String(r.partner_name))) return true;
  return B2B_RE.test(`${r.signal} ${r.category} ${r.sub_category}`);
}
function cleanPhrase(s: string) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9\s/+-]/g, " ")
    .split(/[\s/]+/).filter((w) => w && !FILLER.has(w)).join(" ").trim();
}
// Canonical vocabulary per family, filled once per request from `synonym` + `family`.

async function loadFamilyVocab(sb: SupabaseClient) {
  const [{ data: syns }, { data: fams }] = await Promise.all([
    sb.from("synonym").select("token, family, role"),
    sb.from("family").select("family, sector"),
  ]);
  const map: Record<string, string[]> = {};
  for (const f of fams || []) {
    const k = String(f.family).toLowerCase();
    map[k] = [...new Set([...(map[k] || []), cleanPhrase(String(f.family).replace(/_/g, " "))])].filter(Boolean);
  }
  for (const s of syns || []) {
    const k = String(s.family).toLowerCase();
    const t = cleanPhrase(String(s.token));
    if (!t) continue;
    map[k] = [...new Set([...(map[k] || []), t])];
  }
  return map;
}
function anchorQueryText(anchor: Anchor) {
  // Broad family synonyms must not change a specific persona into an entire sector.
  const canon: string[] = [];
  const own = [canonicalAnchor(anchor.canonical)].map(cleanPhrase).filter(Boolean);
  const words = [...new Set([...canon, ...own])];
  return (words.join(" ") || cleanPhrase(anchor.canonical) || anchor.canonical).trim();
}



/* ------------------------------------- handler ------------------------------------- */
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return new Response(JSON.stringify({ error: "Planning service unavailable" }), { status: 503, headers: CORS });
  const sb = createClient(url, key);
  try {
    const parsed = requestSchema.safeParse(await req.json());
    if (!parsed.success) return new Response(JSON.stringify({ error: "Invalid planner request", details: parsed.error.flatten().fieldErrors }), { status: 400, headers: { ...CORS, "Content-Type": "application/json" } });
    const body = parsed.data;
    let ir: IR | null = body.query_ir ?? null;
    const brief: string = body.brief ?? "";
    let source = ir ? "client" : "";

    // Page filters intersect the original brief; clearing a page filter restores the brief.
    if (ir && body.filters) {
      const cut = restrictDimensions(irSchema.parse(ir).dimensions, body.filters);
      if (cut.empty) return new Response(JSON.stringify({ refuse: { flag: true, reason: "These filters conflict with the original audience request. No matching audience is shown." }, people_reach: 0 }), { headers: { ...CORS, "Content-Type": "application/json" } });
      ir = { ...ir, dimensions: cut.dimensions };
      source = "filter";
    }

    if (!ir && brief) {
      try {
        const vr = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/vertex-parse`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          },
          body: JSON.stringify({ brief }),
        });
        const vj = await vr.json().catch(() => ({}));
        if (vj?.query_ir?.anchors?.length || vj?.query_ir?.refuse?.flag) {
          ir = vj.query_ir as IR;
          source = vj.cached ? "cache" : "gemini";
        }
      } catch (e) {
        console.error("vertex-parse unavailable", e);
      }
      if (!ir) {
        return new Response(JSON.stringify({
          refuse: { flag: true, reason: "Your request could not be interpreted reliably. No local or partial estimate is substituted; please retry." },
          people_reach: 0, source: "unavailable",
        }), { headers: { ...CORS, "Content-Type": "application/json" } });
      }
    }
    if (!ir) return new Response(JSON.stringify({ error: "brief or query_ir required" }), { status: 400, headers: CORS });
    if (ir.refuse?.flag) {
      return new Response(JSON.stringify({ refuse: ir.refuse, people_reach: 0, query_ir: ir, source }), {
        headers: { ...CORS, "Content-Type": "application/json" },
      });
    }

    ir = irSchema.parse(JSON.parse(semanticIrKey(ir))) as IR;
    const scopeError = unsupportedScope(irSchema.parse(ir).dimensions);
    if (scopeError || (ir.dimensions.above_age != null && ir.dimensions.above_age >= 47)) return new Response(JSON.stringify({ refuse: { flag: true, reason: scopeError || "The open-ended 47+ bucket cannot support this exact age threshold. Select a documented age band instead." }, people_reach: 0, query_ir: ir }), { headers: { ...CORS, "Content-Type": "application/json" } });
    const ENGINE_VERSION = "v33-balanced-retrieval";
    // Fingerprint source metadata and modelling rules, not just the user sentence.
    const catalogue: Array<Record<string, any>> = [];
    for (let page = 0; ; page++) {
      const { data, error } = await sb.from("signal").select("master_signal_id,signal,category,sub_category,partner_name,volume,reliability,product_families,platform_tags,row_role,pct_metro,pct_tier1,pct_tier2,pct_tier3,pct_female,pct_male,pct_others,pct_lt22,pct_23_28,pct_29_34,pct_35_40,pct_41_46,pct_47plus").order("master_signal_id").range(page * 1000, page * 1000 + 999);
      if (error) throw new Error("Catalogue revision unavailable");
      catalogue.push(...(data || []));
      if ((data || []).length < 1000) break;
    }
    const ruleSnapshot = await Promise.all(["partner_universe", "partner_rho", "intra_overlap_rule", "and_intersect_rho", "india_pop_cap", "family", "synonym"].map(async (table) => {
      const { data, error } = await sb.from(table).select("*");
      if (error) throw new Error("Audience rules unavailable");
      return (data || []).map((r) => JSON.stringify(r)).sort();
    }));
    const dataRevision = await sha256(JSON.stringify([catalogue, ruleSnapshot]));
    const evidence: "actual" | "intent" | null =
      body.evidence === "actual" || body.evidence === "intent" ? body.evidence : null;
    const disabledIds = Array.isArray(body.disabled_ids)
      ? body.disabled_ids.map(String).sort()
      : [];
    const extraIds = Array.isArray(body.extra_ids)
      ? body.extra_ids.map(String).sort()
      : [];
    const irHash = await sha256(
      ENGINE_VERSION + dataRevision + semanticIrKey(ir as unknown as Record<string, unknown>) + String(evidence) + JSON.stringify(disabledIds) + JSON.stringify(extraIds),
    );
    const cached = await sb.from("result_cache").select("payload,created_at").eq("query_ir_hash", irHash).maybeSingle();
    if (cached.data?.payload && Date.now() - Date.parse(cached.data.created_at) < 300000) {
      return new Response(JSON.stringify({ ...cached.data.payload, source, cached: true }), {
        headers: { ...CORS, "Content-Type": "application/json" },
      });
    }

    const payload = await plan(sb, ir, null, evidence, disabledIds, extraIds, catalogue);
    let validation: { status: string; reasons: string[] };
    if (payload.refuse?.flag) validation = { status: "blocked", reasons: [payload.refuse.reason || "Evidence unavailable"] };
    else {
      try {
        const reviewInput = { query_ir: ir, base_cohort: payload.base_cohort, total: payload.total_people, actual: payload.actual_people, intent: payload.intent_people, geo: payload.geo_split, age: payload.age_split, gender: payload.gender_split, signals: [...(payload.matched_signals || []), ...(payload.suggested_signals || [])].filter((r: { selected: boolean }) => r.selected), limitations: ["Aggregate-signal reach is modelled, not identity-level deduplication", "Demographics use per-signal source marginals; multi-dimension intersections assume independence, not measured joint membership"] };
        const reviewKey = `output-review:${await sha256(REVIEW_VERSION + JSON.stringify(reviewInput))}`;
        const { data: reviewed } = await sb.from("result_cache").select("payload").eq("query_ir_hash", reviewKey).maybeSingle();
        validation = reviewed?.payload?.validation || await reviewOutput(reviewInput);
        if (!reviewed?.payload?.validation) await sb.from("result_cache").upsert({ query_ir_hash: reviewKey, query_ir: ir, payload: { validation } });
      } catch (error) {
        console.error("Output evidence review unavailable", error instanceof Error ? error.name : "unknown");
        validation = { status: "unavailable", reasons: ["The independent Gemini evidence check is unavailable. Retry before using this estimate."] };
      }
    }
    const checked = { ...payload, data_revision: dataRevision.slice(0, 12), validation, planning_confidence: "Modelled" };
    if (validation.status === "blocked" || validation.status === "unavailable") {
      return new Response(JSON.stringify({ refuse: { flag: true, reason: validation.reasons.join(" ") || "The audience could not be validated." }, people_reach: 0, query_ir: ir, validation, source, cached: false }), { headers: { ...CORS, "Content-Type": "application/json" } });
    }

    await sb.from("result_cache").upsert({ query_ir_hash: irHash, query_ir: ir, payload: checked, created_at: new Date().toISOString() });
    return new Response(JSON.stringify({ ...checked, source, cached: false }), {
      headers: { ...CORS, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("plan-audience failed", e instanceof Error ? e.name : "unknown");
    return new Response(JSON.stringify({ error: e instanceof Error && /source band|income value|percentage|demographic distribution/.test(e.message) ? e.message : "Planning could not be validated. Please retry." }), {
      status: 500, headers: { ...CORS, "Content-Type": "application/json" },
    });
  }
});

/* --------------------------------- matching (embeddings) --------------------------------- */
type Hit = {
  master_signal_id: string; partner_name: string; pii: string; signal: string;
  product_families: string; platform_tags: string | null; layer: string; sector: string;
  category: string; sub_category: string; volume: number; reliability: number; sim: number;
  cls: "actual" | "intent"; nest_key?: string | null;
};

function classify(r: any): "actual" | "intent" {
  if (ACTUAL_PARTNERS.has(r.partner_name)) return "actual";
  if (ACTUAL_TEXT.test(`${r.signal} ${r.category} ${r.sub_category}`)) return "actual";
  return "intent";
}

async function matchAnchor(sb: SupabaseClient, anchor: Anchor, mods: Modifier[], otherFamilies: string[], catalogue: Array<Record<string, any>> = []) {
  const isPlatform = PLATFORM_RE.test(anchor.canonical) || PLATFORM_RE.test(anchor.tokens.join(" "));
  const wantsB2B = B2B_RE.test([anchor.canonical, ...anchor.tokens, anchor.family].join(" "));
  const queryText = anchorQueryText(anchor);
  const [vec] = await embed([queryText], "RETRIEVAL_QUERY");
  const { data: knn, error } = await sb.rpc("match_signals", {
    query_embedding: JSON.stringify(vec),
    match_count: 60,
    min_sim: 0.5,
  });
  if (error) throw error;

  let rows: any[] = (knn || []).map((r: any) => ({ ...r, retrieval_core: true })).sort((a: any, b: any) =>
    Number(b.sim) - Number(a.sim) || String(a.master_signal_id).localeCompare(String(b.master_signal_id))
  );

  // Family rows keep the matcher honest for exact family asks. "other" is a
  // catch-all bucket, not a family, so it is never used to seed rows.
  if (anchor.family && anchor.family !== "other" && !isPlatform) {
    const { data: fam } = await sb.from("signal")
      .select("master_signal_id, partner_name, pii, signal, product_families, platform_tags, layer, sector, category, sub_category, volume, reliability")
      .eq("row_role", "intent").gt("reliability", 0)
      .ilike("product_families", `%${anchor.family}%`).limit(2000);
    const exact = (fam || []).filter((r: any) =>
      String(r.product_families || "").split(",").map((s: string) => s.trim()).includes(anchor.family)
    );
    const tokenHit = exact.filter((r: any) =>
      [anchor.canonical, ...anchor.tokens].some((t) => squash(`${r.signal} ${r.sub_category} ${r.category}`).includes(squash(t)))
    );
    // Always seed the family's own consumer rows so two phrasings of the same
    // intent cannot land on wildly different candidate sets.
    const add = tokenHit;
    const seen = new Set(rows.map((r) => r.master_signal_id));
    for (const r of add) {
      if (seen.has(r.master_signal_id)) continue;
      seen.add(r.master_signal_id);
      rows.push({ ...r, sim: 0.95, retrieval_core: true });
    }
  }

  if (catalogue.length && !isPlatform) {
    const counts = new Map<string, number>();
    for (const row of catalogue) if (row.category) counts.set(row.category, (counts.get(row.category) || 0) + 1);
    // Large generic categories are already covered by vectors/exact lexical matches.
    // Small context categories keep admission stages and other low-volume evidence visible.
    const categories = [...counts.keys()].filter((key) => (counts.get(key) || 0) <= 80).sort();
    const contextKey = `context:${await sha256(REVIEW_VERSION + anchor.canonical + JSON.stringify(categories))}`;
    const { data: cachedContext } = await sb.from("result_cache").select("payload").eq("query_ir_hash", contextKey).maybeSingle();
    const selectedCategories: string[] = cachedContext?.payload?.categories || await retrievalCategories(anchor.canonical, categories);
    if (!cachedContext?.payload?.categories) await sb.from("result_cache").upsert({ query_ir_hash: contextKey, query_ir: { concept: anchor.canonical }, payload: { categories: selectedCategories } });
    if (selectedCategories.length) {
      const { data, error } = await sb.from("signal").select("master_signal_id,partner_name,pii,signal,product_families,platform_tags,layer,sector,category,sub_category,volume,reliability").in("category", selectedCategories).gt("reliability", 0).gt("volume", 0).order("master_signal_id").limit(1000);
      if (error) throw new Error("Contextual catalogue evidence unavailable");
      const seen = new Set(rows.map((r) => r.master_signal_id));
      for (const row of data || []) if (!seen.has(row.master_signal_id)) rows.push({ ...row, sim: 0.8 });
    }
  }

  // Income / affluence asks resolve on the demographic income ladder, never on
  // property ownership bands ("20 lakhs - 30 Lakhs | Home").
  const incomeText = `${anchor.canonical} ${anchor.tokens.join(" ")}`;
  if (INCOME_RE.test(incomeText)) {
    const { data: inc } = await sb.from("signal")
      .select("master_signal_id, partner_name, pii, signal, product_families, platform_tags, layer, sector, category, sub_category, volume, reliability")
      .gt("reliability", 0).ilike("signal", "%| Income%").limit(500);
    const interval = incomeInterval(anchor.canonical);
    const keep = (inc || []).filter((r: any) => {
      if (/home|property|ownership/i.test(`${r.signal} ${r.category}`)) return false;
      if (interval) return incomeBandIncluded(String(r.signal), interval);
      return /\bincome\b/i.test(incomeText);
    });
    rows = keep.map((r: any) => ({ ...r, sim: 0.95 }));
  }

  // Business / RFQ supplier rows never belong in a consumer audience.
  if (!wantsB2B) {
    const consumer = rows.filter((r: any) => !isB2BRow(r));
    rows = consumer;
  }


  if (isPlatform) {
    if (otherFamilies.length) {
      // Platform AND product family -> only that platform's rows in that family.
      const { data: pf } = await sb.from("signal")
        .select("master_signal_id, partner_name, pii, signal, product_families, platform_tags, layer, sector, category, sub_category, volume, reliability")
        .eq("row_role", "intent").gt("reliability", 0)
        .eq("platform_tags", "quick_commerce").limit(3000);
      rows = (pf || []).filter((r: any) => {
        const fams = String(r.product_families || "").split(",").map((s: string) => s.trim());
        return otherFamilies.some((f) => fams.includes(f));
      }).map((r: any) => ({ ...r, sim: 0.9 }));
    } else {
      // Platform only -> the platform's own user universe (KPI), plus its top nodes and
      // the semantic q-commerce overlays from other partners for the signals table.
      const { data: zp } = await sb.from("signal")
        .select("master_signal_id, partner_name, pii, signal, product_families, platform_tags, layer, sector, category, sub_category, volume, reliability")
        .eq("platform_tags", "quick_commerce").eq("row_role", "intent")
        .order("volume", { ascending: false }).limit(12);
      const DIMLIKE = /^(android|ios|male|female|others?|[\d]+\s*-\s*[\d]+k|sampling)$/i;
      const seenP = new Set(rows.map((r: any) => r.master_signal_id));
      for (const r of zp || []) {
        if (seenP.has(r.master_signal_id) || DIMLIKE.test(String(r.signal || "").trim())) continue;
        rows.push({ ...r, sim: 0.9 });
      }
      // Interest-backed q-commerce overlays from other partners.
      const { data: ov } = await sb.from("signal")
        .select("master_signal_id, partner_name, pii, signal, product_families, platform_tags, layer, sector, category, sub_category, volume, reliability")
        .eq("row_role", "intent").gt("reliability", 0)
        .is("platform_tags", null)
        .or("signal.ilike.%commerce%,signal.ilike.%grocery%,sub_category.ilike.%commerce%")
        .order("volume", { ascending: false }).limit(15);
      for (const r of ov || []) if (!seenP.has(r.master_signal_id)) rows.push({ ...r, sim: 0.6 });
      rows = rows.filter((r: any) => !DIMLIKE.test(String(r.signal || "").trim()));
    }
  }

  rows = rows.filter((r) => Number.isFinite(Number(r.volume)) && Number(r.volume) > 0 && Number(r.reliability) > 0 && Number(r.reliability) <= 1);
  const unique = new Map<string, any>();
  for (const row of rows) unique.set(row.master_signal_id, row);
  rows = [...unique.values()].sort((a, b) => Number(Boolean(b.retrieval_core)) - Number(Boolean(a.retrieval_core)) || Number(b.sim) - Number(a.sim) || String(a.master_signal_id).localeCompare(String(b.master_signal_id))).slice(0, 240);
  if (rows.length) {
    const fingerprint = await sha256(REVIEW_VERSION + canonicalAnchor(anchor.canonical) + JSON.stringify(rows.map((r) => [r.master_signal_id, r.signal, r.category, r.sub_category, r.partner_name, r.volume, r.reliability])));
    const { data: prior } = await sb.from("result_cache").select("payload").eq("query_ir_hash", `evidence:${fingerprint}`).maybeSingle();
    let decisions = prior?.payload?.decisions;
    if (!Array.isArray(decisions)) {
      decisions = await selectEvidence(anchor.canonical, rows);
      await sb.from("result_cache").upsert({ query_ir_hash: `evidence:${fingerprint}`, query_ir: { concept: anchor.canonical }, payload: { decisions } });
    }
    const direct = new Set(decisions.filter((r: any) => r.role === "direct").map((r: any) => r.index));
    rows = rows.filter((_r, index) => direct.has(index));
  }

  // Anchor's own modifiers only.
  const myMods = mods.filter((m) => !m.applies_to?.length || m.applies_to.includes(anchor.id));
  const preMod: any[] = rows;
  let scale = 1;
  let nested = false;
  for (const m of myMods) {
    const t = squash(m.token);
    if (!t) continue;
    // A named modifier requires corresponding source evidence. Premium/luxury/
    // affluence are not interchangeable, and missing evidence is never a 12% guess.
    const preferred = rows.filter((r) => squash(`${r.signal} ${r.sub_category} ${r.category}`).includes(t));
    rows = preferred;
    nested = preferred.length > 0;
  }

  const hits: Hit[] = rows.map((r: any) => ({
    ...r, volume: Number(r.volume), reliability: Number(r.reliability), cls: classify(r),
    // Modifier-kept rows of one partner describe the same premium cohort: parent absorbs child.
    nest_key: nested ? `${r.partner_name}::${r.pii}::mod` : null,
  }));
  const contextHits: Hit[] = preMod.map((r: any) => ({
    ...r, volume: Number(r.volume), reliability: Number(r.reliability), cls: classify(r), nest_key: null,
  }));
  return { hits, contextHits, isPlatform, scale, modifiers: myMods };
}


/* --------------------------------- scoring --------------------------------- */
// Cube-derived share of each signal that survives the selected geo/age/gender slice.
// A signal with no cells inside the slice contributes 0 — never its national volume.
// With no filter selected every share is exactly 1, so filtered <= unfiltered always.
async function sliceShares(
  sb: SupabaseClient, ids: string[], geos: string[], ages: string[], genders: string[], above: number | null,
) {
  const out: Record<string, number> = {};
  if (!ids.length) return out;
  const filtered = !!(geos.length || ages.length || genders.length || above != null);
  if (!filtered) {
    for (const id of ids) out[id] = 1;
    return out;
  }
  for (const id of ids) out[id] = 0;
  const cells = await cubeCells(sb, ids);
  const full: Record<string, number> = {}, cut: Record<string, number> = {};
  for (const c of cells) {
    const id = c.master_signal_id;
    full[id] = (full[id] || 0) + Number(c.volume || 0);
    if (geos.length && !geos.includes(c.geo_tier)) continue;
    if (ages.length && !ages.includes(c.age_bucket)) continue;
    if (genders.length && !genders.includes(c.gender_bucket)) continue;
    cut[id] = (cut[id] || 0) + Number(c.volume || 0) * ageWeight(c.age_bucket, above);
  }
  for (const id of ids) out[id] = full[id] > 0 ? Math.min(1, (cut[id] || 0) / full[id]) : 0;
  return out;
}

async function cubeCells(sb: SupabaseClient, ids: string[]) {
  const all: ReturnType<typeof sourceCells> = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.from("signal").select(DEMOGRAPHIC_COLUMNS)
      .in("master_signal_id", ids.slice(i, i + 200)).order("master_signal_id");
    if (error || (data || []).length !== ids.slice(i, i + 200).length) throw new Error("Source demographic evidence unavailable");
    for (const row of data || []) all.push(...sourceCells(row as unknown as Record<string, unknown>));
  }
  return all;
}

async function uniquePeopleForClass(

  sb: SupabaseClient,
  rows: Hit[],
  shareMap: Record<string, number>,
  mode: IR["mode"],
  population: number,
) {
  if (!rows.length) return 0;
  const [{ data: intra }, { data: pr }, { data: uni }] = await Promise.all([
    sb.from("intra_overlap_rule").select("*"),
    sb.from("partner_rho").select("*"),
    sb.from("partner_universe").select("*"),
  ]);
  const rhoOf = (id: string) => {
    const r = (intra || []).find((x: any) => x.rule_id === id);
    return r ? Number(r[modeCol(mode)]) : 0.14;
  };

  type It = { partner: string; pii: string; families: string[]; sector: string; vol: number; name: string; nest: string | null };
  const items: It[] = [];
  for (const r of rows) {
    const share = shareMap[r.master_signal_id] ?? 0;
    const vol = Number(r.volume || 0) * share * Number(r.reliability || 1);
    if (vol <= 0) continue;
    items.push({
      partner: r.partner_name, pii: r.pii,
      families: String(r.product_families || "").split(",").map((s) => s.trim()).filter(Boolean), sector: String(r.sector || ""),
      vol, name: String(r.signal || "").toLowerCase(), nest: r.nest_key ?? null,
    });
  }

  // The same partner signal/SKU represented by phone and device is one person set.
  const identifierGroups = new Map<string, It[]>();
  for (const it of items) {
    const key = `${it.partner}::${squash(it.name)}::${it.nest || ""}`;
    identifierGroups.set(key, [...(identifierGroups.get(key) || []), it]);
  }
  const deduped: It[] = [];
  for (const group of identifierGroups.values()) {
    const largest = [...group].sort((a, b) => b.vol - a.vol)[0];
    deduped.push({ ...largest, vol: Math.max(...group.map((row) => row.vol)) });
  }

  // Bands of one variable (income ladders, age buckets) are mutually exclusive
  // cuts of the same person base: they add, they never nest and never take rho.
  const merged = mergeExclusiveBands(deduped);

  // Within one partner and evidence class, smaller same-family/sector rows are
  // mostly nested inside the largest row; they are never blindly summed.
  const groups = new Map<string, It[]>();
  for (const it of merged) groups.set(it.partner, [...(groups.get(it.partner) || []), it]);

  const nodes: { partner: string; people: number; families: Set<string>; sectors: Set<string> }[] = [];
  for (const [partner, lst0] of groups) {
    const lst = [...lst0].sort((a, b) => b.vol - a.vol);
    let u = lst[0].vol;
    const accF = new Set(lst[0].families);
    const accS = new Set([lst[0].sector].filter(Boolean));
    for (const cur of lst.slice(1)) {
      const sameFamily = cur.families.some((f) => accF.has(f));
      const sameSector = !!cur.sector && accS.has(cur.sector);
      const rho = sameFamily || sameSector ? 0.85 : Math.max(0.35, rhoOf("R5_SIBLING"));
      u = booleanReach(u, cur.vol, population, rho).union;
      cur.families.forEach((f) => accF.add(f));
      if (cur.sector) accS.add(cur.sector);
    }
    const caps = (uni || []).filter((x: any) => x.partner_name === partner).map((x: any) => Number(x.universe));
    if (caps.length) u = Math.min(u, Math.max(...caps));
    u = Math.min(u, lst.reduce((s, x) => s + x.vol, 0));
    nodes.push({ partner, people: u, families: accF, sectors: accS });
  }

  // Across partners, calculate AND once and derive OR as A+B-AND.
  nodes.sort((a, b) => b.people - a.people);
  let reach = nodes[0].people;
  const accF = new Set(nodes[0].families);
  const accS = new Set(nodes[0].sectors);
  const priorPartners = [nodes[0].partner];
  for (const n of nodes.slice(1)) {
    const same = [...n.families].some((f) => accF.has(f));
    const sameSector = [...n.sectors].some((sector) => accS.has(sector));
    const rel = same ? "same_family" : sameSector ? "sibling_family" : "distant_family";
    const candidates = (pr || []).filter((x: any) => priorPartners.some((partner) =>
      ((x.partner_a === partner && x.partner_b === n.partner) || (x.partner_b === partner && x.partner_a === n.partner)) &&
      x.attribute_relation === rel
    ));
    const stored = Math.max(0, ...candidates.map((x: any) => Number(x.rho_same_pii || x.base_rho || 0)));
    const rho = same ? Math.min(0.70, Math.max(0.65, stored)) : Math.min(0.85, Math.max(0.08, stored));
    reach = booleanReach(reach, n.people, population, rho).union;
    n.families.forEach((f) => accF.add(f));
    n.sectors.forEach((sector) => accS.add(sector));
    priorPartners.push(n.partner);
  }
  return Math.min(reach, population);
}

async function pairRho(sb: SupabaseClient, familyA: string, familyB: string) {
  const { data } = await sb.from("and_intersect_rho").select("rho_and_expected")
    .or(`and(family_a.eq.${familyA},family_b.eq.${familyB}),and(family_a.eq.${familyB},family_b.eq.${familyA})`);
  return data?.[0] ? Number(data[0].rho_and_expected) : (familyA === familyB ? 0.75 : 0.12);
}

async function exclusionAnchors(sb: SupabaseClient, exclusions: string[], FAMILY_VOCAB: Record<string, string[]>): Promise<Anchor[]> {
  if (!exclusions.length) return [];
  const { data } = await sb.from("synonym").select("token, family").eq("role", "anchor");
  return exclusions.map((value, index) => {
    const canonical = canonicalAnchor(value);
    const exact = (data || []).find((row: any) => canonicalAnchor(String(row.token)) === canonical);
    const vocabFamily = Object.entries(FAMILY_VOCAB).find(([, terms]) =>
      terms.some((term) => canonicalAnchor(term) === canonical)
    )?.[0];
    const canonicalRoots = canonical.split(/\s+/).filter(Boolean).map((word) => word.slice(0, 3));
    const rootedFamily = Object.keys(FAMILY_VOCAB).find((family) => {
      const familyRoots = family.replace(/_/g, " ").split(/\s+/).filter(Boolean).map((word) => word.slice(0, 3));
      return canonicalRoots.some((root) => root.length === 3 && familyRoots.includes(root));
    });
    return {
      id: `x${index + 1}`,
      canonical,
      family: String(exact?.family || vocabFamily || rootedFamily || canonical.replace(/\s+/g, "_")).toLowerCase(),
      role: "exclude",
      tokens: [canonical],
    };
  }).filter((anchor) => anchor.canonical);
}

async function platformUniverse(sb: SupabaseClient, geos: string[], ages: string[], genders: string[], above: number | null) {
  const { data: uni } = await sb.from("partner_universe").select("*").eq("partner_name", "Zepto");
  const total = Math.max(0, ...(uni || []).map((u: any) => Number(u.universe)));
  // Slice the platform universe with the platform's own cube shape.
  const { data: zrows } = await sb.from("signal")
    .select("master_signal_id")
    .eq("partner_name", "Zepto").eq("row_role", "intent").limit(400);
  const ids = (zrows || []).map((r: any) => r.master_signal_id);
  if (!ids.length || (!geos.length && !ages.length && !genders.length && above == null)) return total;
  const shares = await sliceShares(sb, ids, geos, ages, genders, above);
  // Platform cube is a modelled shape, not a new independent buyer audience.
  const mean = ids.reduce((sum: number, id: string) => sum + (shares[id] || 0), 0) / ids.length;
  return total * mean;

}

async function popSlice(sb: SupabaseClient, geos: string[], ages: string[], genders: string[], above: number | null) {
  const { data: caps } = await sb.from("india_pop_cap").select("*");
  let pop = 0;
  for (const c of caps || []) {
    if (geos.length && !geos.includes(c.geo_tier)) continue;
    if (ages.length && !ages.includes(c.age_bucket)) continue;
    if (genders.length && !genders.includes(c.gender_bucket)) continue;
    const w = ageWeight(c.age_bucket, above);
    pop += Number(c.india_18plus_ceiling) * w;
  }
  if (!caps?.length) throw new Error("Population boundaries unavailable");
  return pop;
}

// Bars come from the same cube cells that drive the headline. Each signal's cells are
// rescaled to that signal's own volume so cube-thin rows can never distort the mix.
async function splits(
  sb: SupabaseClient, ids: string[], geos: string[], ages: string[], genders: string[], above: number | null,
  volOf: Record<string, number> = {},
) {
  const geo: Record<string, number> = {}, age: Record<string, number> = {}, gen: Record<string, number> = {};
  {
    const rows = await cubeCells(sb, ids);
    const totals: Record<string, number> = {};
    for (const r of rows) totals[r.master_signal_id] = (totals[r.master_signal_id] || 0) + (Number(r.volume) || 0);
    for (const r of rows) {
      if (geos.length && !geos.includes(r.geo_tier)) continue;
      if (ages.length && !ages.includes(r.age_bucket)) continue;
      if (genders.length && !genders.includes(r.gender_bucket)) continue;
      const w = ageWeight(r.age_bucket, above);
      const tot = totals[r.master_signal_id] || 0;
      const target = volOf[r.master_signal_id];
      const k = tot > 0 && target ? target / tot : 1;
      const v = Number(r.volume) * w * k;
      geo[r.geo_tier] = (geo[r.geo_tier] || 0) + v;
      age[r.age_bucket] = (age[r.age_bucket] || 0) + v;
      gen[r.gender_bucket] = (gen[r.gender_bucket] || 0) + v;
    }
  }

  const n = (d: Record<string, number>) => {
    const s = Object.values(d).reduce((a, b) => a + b, 0) || 1;
    return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v / s]));
  };
  const total = Object.values(geo).reduce((a, b) => a + b, 0);
  return { geo: n(geo), age: n(age), gen: n(gen), total };
}

/* --------------------------------- plan --------------------------------- */
type Baseline = { people_reach?: number; actual_people?: number; intent_people?: number } | null;

const peopleOf = (r: Hit) => Number(r.volume || 0) * Number(r.reliability || 1);
const TEST_RE = /(sample|test|dummy)/i;

async function plan(
  sb: SupabaseClient,
  ir: IR,
  baseline: Baseline = null,
  evidence: "actual" | "intent" | null = null,
  disabledIds: string[] = [],
  extraIds: string[] = [],
  catalogue: Array<Record<string, any>> = [],
): Promise<Record<string, any>> {
  const FAMILY_VOCAB = await loadFamilyVocab(sb);
  let geos = ir.dimensions.geo_tier || [];

  const ages = ir.dimensions.age_bucket || [];
  const genders = ir.dimensions.gender_bucket || [];
  const above = ir.dimensions.above_age;
  const mods = ir.modifiers || [];

  const anchors = ir.anchors || [];


  const disabled = new Set(disabledIds);
  const extra = new Set(extraIds);
  const population = await popSlice(sb, geos, ages, genders, above);

  /* 1. match every anchor once */
  const matches: { anchor: Anchor; hits: Hit[]; isPlatform: boolean; scale: number; others: string[] }[] = [];
  for (const a of anchors) {
    const samePiece = anchors.filter((b) => b.id !== a.id && (b.group ?? 0) === (a.group ?? 0) && !PLATFORM_RE.test(b.canonical));
    const others = PLATFORM_RE.test(a.canonical) && (ir.join === "AND" || new Set(anchors.map((b) => b.group ?? 0)).size > 1) ? samePiece.map((b) => b.family) : [];
    const m = await matchAnchor(sb, a, mods, others, catalogue);
    matches.push({ anchor: a, hits: m.hits, isPlatform: m.isPlatform, scale: m.scale, others });
  }

  if (matches.some((m) => !m.hits.length)) return { query_ir: ir, refuse: { flag: true, reason: `No direct catalogue evidence supports ${matches.filter((m) => !m.hits.length).map((m) => m.anchor.canonical).join(", ")}. Adjacent categories and payer proxies are not substituted.` }, people_reach: 0 };

  /* 2. the matched table: what the planner actually sees and ticks */
  // Keep each anchor's selected population stable whether it is planned alone or
  // beside other anchors. A combined query must reuse the same A and B values.
  const perAnchor = 60;
  const tableByAnchor: Hit[][] = matches.map(() => []);
  matches.forEach((m, i) => {
    for (const r of [...m.hits].sort((a, b) => peopleOf(b) - peopleOf(a))) {
      if (TEST_RE.test(r.signal)) continue;
      tableByAnchor[i].push(r);
      if (tableByAnchor[i].length >= perAnchor) break;
    }
  });
  const takenIds = new Set(tableByAnchor.flat().map((r) => r.master_signal_id));

  /* 3. expand selection: catalog rows close to the anchors but outside the table */
  const suggestionByAnchor: Hit[][] = matches.map(() => []);
  const suggestedIds = new Set<string>();
  matches.forEach((m, i) => {
    for (const r of [...m.hits].sort((a, b) => Number(b.sim || 0) - Number(a.sim || 0) || peopleOf(b) - peopleOf(a))) {
      if (takenIds.has(r.master_signal_id) || suggestedIds.has(r.master_signal_id)) continue;
      if (TEST_RE.test(r.signal) || peopleOf(r) < 1000) continue;
      suggestedIds.add(r.master_signal_id);
      suggestionByAnchor[i].push(r);
      if (suggestionByAnchor[i].length >= 12) break;
    }
  });
  const suggestionRows = suggestionByAnchor.flat().slice(0, 12);
  const suggestionKeep = new Set(suggestionRows.map((r) => r.master_signal_id));

  /* 4. live set = ticked table rows + ticked suggestions */
  const scored: { anchor: Anchor; live: Hit[]; total: number; actual: number; intent: number }[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const live = [
      ...tableByAnchor[i].filter((r) => !disabled.has(r.master_signal_id)),
      ...suggestionByAnchor[i].filter((r) => suggestionKeep.has(r.master_signal_id) && extra.has(r.master_signal_id)),
    ];
    const ids = [...new Set(live.map((h) => h.master_signal_id))];
    const shareMap = await sliceShares(sb, ids, geos, ages, genders, above);
    let total = await uniquePeopleForClass(sb, live, shareMap, ir.mode, population);
    let actual = await uniquePeopleForClass(sb, live.filter((h) => h.cls === "actual"), shareMap, ir.mode, population);
    const intent = await uniquePeopleForClass(sb, live.filter((h) => h.cls === "intent"), shareMap, ir.mode, population);

    if (m.isPlatform) {
      const capAll = await platformUniverse(sb, geos, ages, genders, above);
      // The platform universe is a ceiling, not a replacement for selected evidence.
      actual = Math.min(actual, capAll);
      total = Math.max(total, actual);
    }
    const scaledActual = actual * m.scale;
    const scaledIntent = intent * m.scale;
    scored.push({
      anchor: m.anchor,
      live,
      // Purchase and interest are each complete counts; the anchor total is their union.
      total: Math.min(reconcileUnion(total * m.scale, scaledActual, scaledIntent), population),
      actual: scaledActual,
      intent: scaledIntent,
    });
  }


  /* 5. Boolean algebra across anchors */
  let people = 0, actualPeople = 0, intentPeople = 0;
  const classFallback: string[] = [];

  if (scored.length) {
    // Anchors belonging to the same side of a top-level OR share a group.
    // Inside a group the anchors are combined with AND, the groups with OR,
    // so "(quick commerce AND energy) OR sports nutrition" is sized as written.
    const groupOf = (s: typeof scored[number]) => Number((s.anchor as unknown as { group?: number }).group ?? 0);
    const groupIds = [...new Set(scored.map(groupOf))].sort((a, b) => a - b);
    const grouped = groupIds.length > 1;

    const foldMeasure = async (pick: (s: typeof scored[number]) => number, onlyNonZero: boolean) => {
      const groupValues: { value: number; family: string; signature: string; concept: string }[] = [];
      for (const g of groupIds) {
        const operandKey = (s: typeof scored[number]) => canonicalAnchor(s.anchor.canonical) + JSON.stringify(mods.filter((m) => m.applies_to?.includes(s.anchor.id)).map((m) => [m.token, m.op, m.param]).sort());
        const byConcept = new Map<string, typeof scored[number]>();
        for (const s of scored.filter((s) => groupOf(s) === g)) byConcept.set(operandKey(s), s);
        const all = [...byConcept.values()].sort((a, b) => operandKey(a).localeCompare(operandKey(b)));
        const parts = onlyNonZero ? all.filter((s) => pick(s) > 0) : all;
        if (!parts.length) continue;
        let value = pick(parts[0]);
        let fam = parts[0].anchor.family;
        for (const cur of parts.slice(1)) {
          const rho = await pairRho(sb, fam, cur.anchor.family);
          // AND is calculated exactly once per measure. OR is then A+B-AND;
          // it never estimates overlap through a separate path.
          const b = parts.length === 2
            ? conceptReach(operandKey(parts[0]), operandKey(cur), value, pick(cur), population, rho)
            : booleanReach(value, pick(cur), population, rho);
          value = grouped || ir.join === "AND" ? b.intersection : b.union;
          fam = cur.anchor.family;
        }
        const signature = parts.map(operandKey).join(" AND ");
        if (!groupValues.some((x) => x.signature === signature)) groupValues.push({ value, family: fam, signature, concept: parts.length === 1 ? operandKey(parts[0]) : signature });
      }
      if (!groupValues.length) return 0;
      groupValues.sort((a, b) => a.signature.localeCompare(b.signature));
      let out = groupValues[0].value;
      let fam = groupValues[0].family;
      for (const cur of groupValues.slice(1)) {
        const rho = await pairRho(sb, fam, cur.family);
        out = groupValues.length === 2 ? conceptReach(groupValues[0].concept, cur.concept, out, cur.value, population, rho).union : booleanReach(out, cur.value, population, rho).union;
        fam = cur.family;
      }
      return out;
    };

    people = await foldMeasure((s) => s.total, false);
    actualPeople = await foldMeasure((s) => s.actual, false);
    intentPeople = await foldMeasure((s) => s.intent, false);

    // Evidence parts cannot inflate an AND beyond any constituent audience.
    actualPeople = Math.min(actualPeople, people);
    intentPeople = Math.min(intentPeople, people);
    // Mixed-evidence intersections may have no all-purchase or all-interest path.
    // These are not fabricated as evidence-class counts.
    if (people > actualPeople + intentPeople) {
      return { query_ir: ir, refuse: { flag: true, reason: "This intersection combines different evidence types without a supported joint measurement. No artificial purchase/interest split is shown." }, people_reach: 0 };
    }

    for (const excluded of await exclusionAnchors(sb, ir.exclusions || [], FAMILY_VOCAB)) {
      const matchedX = await matchAnchor(sb, excluded, [], [], catalogue);
      // Excluded B must be the identical population returned when B is planned
      // alone: same ordering, same selection limit, same scaling and same classes.
      const excludedLive = [...matchedX.hits]
        .filter((hit) => !TEST_RE.test(hit.signal))
        .sort((a, b) => peopleOf(b) - peopleOf(a))
        .slice(0, perAnchor);
      const ids = [...new Set(excludedLive.map((hit) => hit.master_signal_id))];
      const shares = await sliceShares(sb, ids, geos, ages, genders, above);
      const rawXTotal = await uniquePeopleForClass(sb, excludedLive, shares, ir.mode, population);
      const xActual = (await uniquePeopleForClass(sb, excludedLive.filter((h) => h.cls === "actual"), shares, ir.mode, population)) * matchedX.scale;
      const xIntent = (await uniquePeopleForClass(sb, excludedLive.filter((h) => h.cls === "intent"), shares, ir.mode, population)) * matchedX.scale;
      const xTotal = Math.min(reconcileUnion(rawXTotal * matchedX.scale, xActual, xIntent), population);
      if (!excludedLive.length) return { query_ir: ir, refuse: { flag: true, reason: `The exclusion ${excluded.canonical} has no supported catalogue evidence; it cannot be silently ignored.` }, people_reach: 0 };
      const selfExcluded = scored.length === 1 && canonicalAnchor(scored[0].anchor.canonical) === canonicalAnchor(excluded.canonical);
      const rho = selfExcluded ? 1 : await pairRho(sb, scored[scored.length - 1].anchor.family, excluded.family);
       people = booleanReach(people, xTotal, population, rho).difference;
       actualPeople = booleanReach(actualPeople, xActual, population, rho).difference;
       intentPeople = booleanReach(intentPeople, xIntent, population, rho).difference;
    }
  }

  const liveHits = scored.flatMap((s) => s.live);
  const uniqueLive = [...new Map(liveHits.map((hit) => [hit.master_signal_id, hit])).values()];
  const evidenceHits = evidence ? uniqueLive.filter((h) => h.cls === evidence) : uniqueLive;
  const allIds = [...new Set(evidenceHits.map((h) => h.master_signal_id))];
  const volOf: Record<string, number> = {};
  for (const h of evidenceHits) volOf[h.master_signal_id] = peopleOf(h);
  const mix = await splits(sb, allIds, geos, ages, genders, above, volOf);
  const filtered = !!(geos.length || ages.length || genders.length || above != null);

  const cap = await popSlice(sb, geos, ages, genders, above);

  if (filtered) {
    const parent = await plan(sb, { ...ir, dimensions: { geo_tier: [], age_bucket: [], gender_bucket: [], city: null, region: null, above_age: null } }, null, null, disabledIds, extraIds, catalogue);
    if (parent.refuse?.flag) return parent;
    const ids = uniqueLive.map((hit) => hit.master_signal_id);
    const volumes = Object.fromEntries(uniqueLive.map((hit) => [hit.master_signal_id, peopleOf(hit)]));
    const cutMix = await splits(sb, ids, geos, ages, genders, above, volumes);
    const wholeMix = await splits(sb, ids, [], [], [], null, volumes);
    const retention = wholeMix.total > 0 ? Math.min(1, cutMix.total / wholeMix.total) : 0;
    people = Number(parent.total_people || 0) * retention;
    actualPeople = Number(parent.actual_people || 0) * retention;
    intentPeople = Number(parent.intent_people || 0) * retention;
  }

  ({ total: people, actual: actualPeople, intent: intentPeople } = capParts(people, actualPeople, intentPeople, cap));
  people = Math.max(0, people);


  people = Math.min(people, actualPeople + intentPeople);
  const violations = validateOutput(people, actualPeople, intentPeople, cap, [Object.values(mix.geo), Object.values(mix.age), Object.values(mix.gen)]);
  if (violations.length) return { query_ir: ir, refuse: { flag: true, reason: "The result failed consistency checks. No audience estimate is shown." }, people_reach: 0 };

  // The evidence toggle is a subset of the same result, never a new calculation.
  const headline = evidence === "actual" ? actualPeople : evidence === "intent" ? intentPeople : people;

  const geo_split = Object.entries(mix.geo).map(([k, sh]) => ({ geo_tier: k, volume: Math.round(headline * sh), share: round4(sh) }));
  const age_split = Object.entries(mix.age).map(([k, sh]) => ({ age_bucket: k, volume: Math.round(headline * sh), share: round4(sh) }));
  const gender_split = Object.entries(mix.gen).map(([k, sh]) => ({ gender_bucket: k, volume: Math.round(headline * sh), share: round4(sh) }));

  const rowOut = (r: Hit, selected: boolean) => ({
    audience_signal: r.signal,
    category: r.category,
    sub_category: r.sub_category,
    evidence_role: "direct",
    sector: r.sector,
    layer: r.layer,
    partner_sources: r.partner_name,
    klass: r.cls === "actual" ? "Actual" : "Intent",
    scale: Math.round(peopleOf(r)),
    master_signal_id: r.master_signal_id,
    selected,
  });
  const tableRows = [...new Map(tableByAnchor.flat().map((hit) => [hit.master_signal_id, hit])).values()]
    .filter((r) => !evidence || r.cls === evidence)
    .sort((a, b) => peopleOf(b) - peopleOf(a))
    .map((r) => rowOut(r, !disabled.has(r.master_signal_id)));
  const suggestions = suggestionRows
    .filter((r) => !evidence || r.cls === evidence)
    .map((r) => rowOut(r, extra.has(r.master_signal_id)));

  const modLine = mods.length
    ? mods.map((m) => {
      const names = (m.applies_to || []).map((id) => anchors.find((a) => a.id === id)?.canonical).filter(Boolean);
      const label = m.token.charAt(0).toUpperCase() + m.token.slice(1);
      return names.length ? `${label} (on ${names.map((n) => title(String(n))).join(", ")} only)` : label;
    }).join(" · ")
    : "none";
  const dimBits = [
    geos.length ? geos.join(", ") : null,
    ages.length ? ages.join(", ") : null,
    genders.length ? genders.join(", ") : null,
    ir.dimensions.city,
    ir.dimensions.region,
    above != null ? `Above ${above}` : null,
  ].filter(Boolean);

  // Label the cohort the way it is actually evaluated: anchors that belong to
  // the same piece of the sentence are ANDed, the join word only separates pieces.
  const labelGroups = new Map<number, string[]>();
  for (const a of anchors) {
    const g = Number((a as unknown as { group?: number }).group ?? 0);
    labelGroups.set(g, [...(labelGroups.get(g) || []), title(a.canonical)]);
  }
  const groupLabels = [...labelGroups.entries()].sort((x, y) => x[0] - y[0]).map(([, names]) => names);
  const includedLabel = groupLabels.length > 1
    ? groupLabels.map((names) => names.length > 1 ? `(${names.join(" AND ")})` : names[0]).join(" OR ")
    : (groupLabels[0]?.join(` ${ir.join} `) || "—");
  const exclusionLabel = (ir.exclusions || []).map((value) => title(canonicalAnchor(value))).filter(Boolean);
  const baseCohort = exclusionLabel.length ? `${includedLabel} EXCLUDING ${exclusionLabel.join(" AND ")}` : includedLabel;

  return {
    query_ir: ir,
    base_cohort: baseCohort,
    modifier_line: modLine,
    dimension_line: dimBits.length ? dimBits.join(" · ") : "none",
    evidence,
    people_reach: Math.round(headline),
    total_people: Math.round(people),
    actual_people: Math.round(actualPeople),
    intent_people: Math.round(intentPeople),
    india_intelligence: Math.round(headline),
    identifier_reach: Math.round(headline),
    planning_confidence: liveHits.some((r) => r.reliability >= 0.7 && peopleOf(r) >= 10000) ? "High" : "Medium",
    matched_signals: tableRows,
    suggested_signals: suggestions,
    geo_split, age_split, gender_split,
    partners: [...new Set(evidenceHits.map((h) => h.partner_name))],
    session: {
      matched_ids: allIds.slice(0, 400),
      anchors: anchors.map((a) => a.canonical),
      join: ir.join,
    },
    how_built: {
      join: ir.join,
      anchors: anchors.map((a) => a.canonical),
      exclusions: ir.exclusions || [],
      modifiers: mods,
      rules: [
        "Reach is modelled from aggregate partner signals; charts use each signal’s own source percentages, normalized over available buckets. Multi-dimension filters assume independence rather than measured joint membership.",
        ...(above != null ? ["The requested age threshold cuts through source age bands; the partial-band share is an explicit uniform-distribution approximation."] : []),
        `Your request was read as: ${baseCohort}`,
        `Focus applied: ${modLine}${dimBits.length ? ` · audience filters: ${dimBits.join(", ")}` : ""}`,
        `Matched against the partner catalogue: ${tableByAnchor.flat().length} audience signals found across ${
          [...new Set(evidenceHits.map((h) => h.partner_name))].length
        } data partners`,
        `${uniqueLive.length} signals are counted in the audience shown${extra.size ? `, including ${extra.size} you added from expand selection` : ""}`,
        `Evidence mix: ${Math.round(actualPeople).toLocaleString("en-IN")} purchase-backed and ${
          Math.round(intentPeople).toLocaleString("en-IN")
        } interest-backed people`,
        ...(classFallback.length
          ? [`${classFallback.join(" and ")} evidence is not carried by every matched audience, so it is reported from the audiences that do carry it.`]
          : []),
        ...(exclusionLabel.length ? [`People also present in ${exclusionLabel.join(" and ")} are removed.`] : []),
        `Cross-partner overlap is estimated before reach is shown; person-level identity deduplication is not available in this catalogue.`,
      ],

    },
  };
}

function title(s: string) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

