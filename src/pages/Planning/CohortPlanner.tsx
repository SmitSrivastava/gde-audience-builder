import React, { useMemo, useRef, useState, useEffect } from "react";
import {
  Row,
  Expression,
  BlockNode,
  GroupNode,
  Block,
  fmt,
  parseCSV,
  getBundledRows,
  datasetStats,
  CORE_LIST,
  CORE_CATEGORIES,
  MODIFIERS,
  INTENTS,
  GEOS,
  AGES,
  GENDERS,
  PlanResult,
} from "@/lib/planningEngine";

import { supabase } from "@/integrations/supabase/client";
import { compilePlannerExpression } from "@/lib/plannerExpression";
import { Button } from "@/components/ui/button";
import { ChevronDown } from "lucide-react";

const LS_KEY = "gde_planning_dataset_v1";

// Keep provider diagnostics out of presentation without changing planner outcomes.
function audienceAgentCopy(text: string): string {
  return text
    .replace(/\bgemini(?:\s+2\.5\s+flash)?\b/gi, "WPP Audience Agent")
    .replace(/\b(?:modelled|modeled|estimated)\s+/gi, "")
    .replace(/\bestimates?\b/gi, "planning figures")
    .replace(/\bguess(?:ed|ing|es)?\b/gi, "assumption");
}

function unavailableCopy(): string {
  return "WPP Audience Agent could not complete this audience request. Please refine your brief or selected filters and try again.";
}

const AgentExplanation = ({ title, children }: { title: string; children: React.ReactNode }) => {
  const [open, setOpen] = useState(false);
  const contentId = React.useId();
  return (
    <div className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
      <Button variant="ghost" className="h-auto w-full justify-between whitespace-normal px-0 py-2 text-left" aria-expanded={open} aria-controls={contentId} onClick={() => setOpen(!open)}>
        <span>{title}</span>
        <ChevronDown className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </Button>
      <div id={contentId} hidden={!open} className="space-y-2 pt-2 text-xs leading-relaxed">{children}</div>
    </div>
  );
};

/* Convert the plan-audience payload (SQL + rules driven) into the UI shape. */
function toPlanResult(brief: string, d: any): PlanResult {
  const groups = (d.matched_signals || []).map((m: any, i: number) => ({
    key: m.master_signal_id || `m${i}`,
    label: m.audience_signal,
    sector: m.sector || "—",
    layer: m.layer || "—",
    klass: m.klass || "Intent",
    partners: [m.partner_sources].filter(Boolean),
    volume: Number(m.scale) || 0,
  }));
  const bars = (arr: any[], key: string) =>
    (arr || []).map((x) => ({ label: x[key], value: Number(x.volume) || 0, pct: (Number(x.share) || 0) * 100 }));
  return {
    title: brief,
    total: Number(d.people_reach) || 0,
    confidence: (d.planning_confidence as PlanResult["confidence"]) || "Medium",
    groups,
    allGroups: groups,
    geo: bars(d.geo_split, "geo_tier"),
    age: bars(d.age_split, "age_bucket"),
    gender: bars(d.gender_split, "gender_bucket"),
    partners: d.partners || [],
    notes: `Your brief was interpreted as ${d.base_cohort || brief}. The audience brings together ${groups.length} matching signals from ${(d.partners || []).length} partner sources.`,
  } as PlanResult;
}



const Bars = ({ title, data }: { title: string; data: { label: string; value: number; pct: number }[] }) => (
  <div>
    <div className="mb-3 text-sm font-semibold text-slate-700">{title}</div>
    <div className="space-y-2.5">
      {data.slice(0, 8).map((d) => (
        <div key={d.label}>
          <div className="mb-1 flex justify-between text-xs text-slate-600">
            <span className="font-medium">{d.label}</span>
            <span>
              {fmt(d.value)} · {d.pct.toFixed(1)}%
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-violet-500 to-cyan-400" style={{ width: `${Math.max(2, d.pct)}%` }} />
          </div>
        </div>
      ))}
    </div>
  </div>
);

const EXAMPLES = ["premium skincare buyers", "SUV intenders", "UPI migration audience", "quick commerce snack buyers", "affluent travellers", "college students", "high-value shoppers"];

const LAYER_CARDS = [
  { t: "Demographics", d: "Age, gender and household cuts", g: "from-indigo-500 to-blue-500" },
  { t: "Affluence", d: "Premium and high-value indicators", g: "from-violet-500 to-fuchsia-500" },
  { t: "Commerce", d: "Purchase and basket behaviour", g: "from-cyan-500 to-teal-500" },
  { t: "Lifestyle", d: "Interests and affinity signals", g: "from-sky-500 to-indigo-500" },
  { t: "Digital & App", d: "App, payments and online activity", g: "from-blue-500 to-violet-500" },
  { t: "Intent", d: "In-market and enquiry signals", g: "from-amber-500 to-orange-500" },
];

let uid = 0;
const nid = () => `n${++uid}`;
const newBlock = (): BlockNode => ({ id: nid(), type: "BLOCK", block: { id: nid(), core_category: CORE_LIST[0], modifiers: [], filters: {} } });
const newGroup = (): GroupNode => ({ id: nid(), type: "GROUP", operator: "AND", children: [newBlock(), newBlock()], group_modifiers: [], filters: {} });

/* ---------------- Build Audience editor ---------------- */
const FilterRow = ({ filters, onChange }: { filters: Block["filters"]; onChange: (f: Block["filters"]) => void }) => (
  <div className="flex flex-wrap gap-2">
    {[
      { k: "geo_tier" as const, list: GEOS, ph: "Any geo tier" },
      { k: "age_bucket" as const, list: AGES, ph: "Any age band" },
      { k: "gender" as const, list: GENDERS, ph: "Any gender" },
    ].map((f) => (
      <select
        key={f.k}
        value={(filters as any)[f.k] || ""}
        onChange={(e) => onChange({ ...filters, [f.k]: e.target.value || undefined })}
        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
      >
        <option value="">{f.ph}</option>
        {f.list.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    ))}
  </div>
);

const ModifierChips = ({ selected, onToggle }: { selected: string[]; onToggle: (m: string) => void }) => (
  <div className="flex flex-wrap gap-1.5">
    {MODIFIERS.map((m) => (
      <button
        key={m}
        onClick={() => onToggle(m)}
        className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
          selected.includes(m) ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow" : "border border-slate-200 bg-white text-slate-600 hover:border-indigo-300"
        }`}
      >
        {m}
      </button>
    ))}
  </div>
);

function ExpressionEditor({ node, onChange, onRemove, depth = 0 }: { node: Expression; onChange: (n: Expression) => void; onRemove?: () => void; depth?: number }) {
  if (node.type === "BLOCK") {
    const b = node.block;
    const set = (patch: Partial<Block>) => onChange({ ...node, block: { ...b, ...patch } });
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-1 flex-wrap gap-2">
            <select value={b.core_category} onChange={(e) => set({ core_category: e.target.value })} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800">
              {CORE_LIST.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <select value={b.intent || ""} onChange={(e) => set({ intent: e.target.value || undefined })} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700">
              <option value="">Any intent</option>
              {INTENTS.map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
            <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700">{CORE_CATEGORIES[b.core_category]?.sector}</span>
          </div>
          {onRemove && (
            <button onClick={onRemove} className="text-xs font-medium text-slate-400 hover:text-rose-500">
              Remove
            </button>
          )}
        </div>
        <div className="mt-3 space-y-2">
          <ModifierChips selected={b.modifiers} onToggle={(m) => set({ modifiers: b.modifiers.includes(m) ? b.modifiers.filter((x) => x !== m) : [...b.modifiers, m] })} />
          <FilterRow filters={b.filters} onChange={(f) => set({ filters: f })} />
        </div>
      </div>
    );
  }

  const g = node;
  const set = (patch: Partial<GroupNode>) => onChange({ ...g, ...patch });
  return (
    <div className={`rounded-2xl border-2 border-dashed p-4 ${depth % 2 ? "border-cyan-200 bg-cyan-50/40" : "border-violet-200 bg-violet-50/40"}`}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-white">
          {(["AND", "OR", "EXCLUDE"] as const).map((op) => (
            <button key={op} onClick={() => set({ operator: op })} className={`px-3 py-1.5 text-xs font-semibold ${g.operator === op ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white" : "text-slate-500 hover:bg-slate-50"}`}>
              {op}
            </button>
          ))}
        </div>
        <ModifierChips selected={g.group_modifiers} onToggle={(m) => set({ group_modifiers: g.group_modifiers.includes(m) ? g.group_modifiers.filter((x) => x !== m) : [...g.group_modifiers, m] })} />
        <FilterRow filters={g.filters} onChange={(f) => set({ filters: f })} />
        {onRemove && (
          <button onClick={onRemove} className="ml-auto text-xs font-medium text-slate-400 hover:text-rose-500">
            Remove group
          </button>
        )}
      </div>
      <div className="space-y-3">
        {g.children.map((c, i) => (
          <ExpressionEditor
            key={c.id}
            node={c}
            depth={depth + 1}
            onChange={(n) => set({ children: g.children.map((x, j) => (j === i ? n : x)) })}
            onRemove={g.children.length > 1 ? () => set({ children: g.children.filter((_, j) => j !== i) }) : undefined}
          />
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <button onClick={() => set({ children: [...g.children, newBlock()] })} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-indigo-300">
          + Add audience block
        </button>
        <button onClick={() => set({ children: [...g.children, newGroup()] })} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-indigo-300">
          + Add nested group
        </button>
      </div>
    </div>
  );
}

type Filters = { geo_tier: string[]; age_bucket: string[]; gender_bucket: string[] };

const GEO_OPTS = ["Metro", "Tier 1", "Tier 2", "Tier 3"];
const AGE_OPTS = ["Less than 22", "23-28", "29-34", "35-40", "41-46", "47+"];
const GENDER_OPTS = ["Female", "Male", "Others"];


const FilterPills = ({
  label, options, selected, onChange,
}: { label: string; options: string[]; selected: string[]; onChange: (v: string[]) => void }) => (
  <div>
    <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = selected.includes(o);
        return (
          <button
            key={o}
            onClick={() => onChange(on ? selected.filter((x) => x !== o) : [...selected, o])}
            className={`rounded-full px-3 py-1 text-[11px] font-medium transition ${
              on ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow" : "border border-slate-200 bg-white text-slate-600 hover:border-indigo-300"
            }`}
          >
            {o}
          </button>
        );
      })}
    </div>
  </div>
);

/* ---------------- AI audience strategy (suggestive) ---------------- */
type Strategy = {
  positioning?: string;
  acquisition?: string[];
  aov_growth?: string[];
  paid_media?: { channel: string; why: string; format: string }[];
  crm?: { channel: string; trigger: string; message: string }[];
  watchouts?: string[];
};

const StratList = ({ title, items, accent }: { title: string; items?: string[]; accent: string }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-5">
    <div className={`mb-3 text-sm font-semibold ${accent}`}>{title}</div>
    <ul className="space-y-2">
      {(items || []).map((t, i) => (
        <li key={i} className="flex gap-2 text-sm leading-relaxed text-slate-700">
          <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  </div>
);

const AudienceStrategy = ({ payload, brief }: { payload: any; brief: string }) => {
  const [data, setData] = useState<Strategy | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = payload ? `${payload.base_cohort}|${payload.people_reach}|${payload.evidence}` : "";

  useEffect(() => {
    if (!payload) {
      setData(null);
      return;
    }
    let cancelled = false;
    (async () => {
      setBusy(true);
      setErr(null);
      try {
        const { data: res, error } = await supabase.functions.invoke("audience-strategy", {
          body: {
            brief,
            base_cohort: payload.base_cohort,
            people_reach: payload.people_reach,
            actual_people: payload.actual_people,
            intent_people: payload.intent_people,
            modifier_line: payload.modifier_line,
            dimension_line: payload.dimension_line,
            partners: payload.partners,
            matched_signals: payload.matched_signals,
            geo_split: payload.geo_split,
            age_split: payload.age_split,
            gender_split: payload.gender_split,
          },
        });
        if (error) throw error;
        if (!cancelled) setData(JSON.parse(JSON.stringify(res, (_key, value) => typeof value === "string" ? audienceAgentCopy(value) : value)) as Strategy);
      } catch (e) {
        if (!cancelled) setErr("Strategy suggestions are unavailable right now.");
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (!payload) return null;

  return (
    <div className="rounded-3xl border border-slate-200 bg-gradient-to-br from-slate-50 to-indigo-50/60 p-7 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-lg font-semibold text-slate-900">Audience Strategy</div>
          <div className="text-xs text-slate-500">Generated for {payload.base_cohort}</div>
        </div>
        <span className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-semibold text-amber-700">
          Suggestive only — not an absolute recommendation
        </span>
      </div>

      {busy && <div className="mt-6 text-sm text-slate-500">Building strategy suggestions…</div>}
      {err && !busy && <div className="mt-6 text-sm text-slate-500">{err}</div>}

      {data && !busy && (
        <div className="mt-6 space-y-5">
          {data.positioning && (
            <div className="rounded-2xl border border-indigo-200 bg-white p-5 text-sm leading-relaxed text-slate-800">
              {data.positioning}
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <StratList title="Acquiring new audience in this space" items={data.acquisition} accent="text-indigo-700" />
            <StratList title="Growing average order value in this cohort" items={data.aov_growth} accent="text-violet-700" />
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="mb-3 text-sm font-semibold text-cyan-700">Best paid media channels</div>
              <div className="space-y-3">
                {(data.paid_media || []).map((p, i) => (
                  <div key={i} className="rounded-xl bg-slate-50 p-3">
                    <div className="text-sm font-semibold text-slate-800">{p.channel}</div>
                    <div className="text-xs text-slate-600">{p.why}</div>
                    <div className="mt-1 text-xs font-medium text-slate-500">Format: {p.format}</div>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="mb-3 text-sm font-semibold text-fuchsia-700">CRM campaigns</div>
              <div className="space-y-3">
                {(data.crm || []).map((c, i) => (
                  <div key={i} className="rounded-xl bg-slate-50 p-3">
                    <div className="text-sm font-semibold text-slate-800">{c.channel}</div>
                    <div className="text-xs text-slate-600">Trigger: {c.trigger}</div>
                    <div className="mt-1 text-xs text-slate-600">{c.message}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          {!!(data.watchouts || []).length && (
            <StratList title="Watch-outs before scaling" items={data.watchouts} accent="text-amber-700" />
          )}
        </div>
      )}
    </div>
  );
};

/* ---------------- page ---------------- */


export default function CohortPlanner() {
  const [rows, setRows] = useState<Row[]>(() => getBundledRows());
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<"search" | "build">("search");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<PlanResult | null>(null);
  const [payload, setPayload] = useState<any>(null);
  // Unfiltered result: filters are a restriction of this, never a fresh plan.
  const [basePayload, setBasePayload] = useState<any>(null);
  const [filters, setFilters] = useState<Filters>({ geo_tier: [], age_bucket: [], gender_bucket: [] });
  const [expr, setExpr] = useState<Expression>(() => newGroup());

  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [chips, setChips] = useState<string[]>(EXAMPLES);
  const fileRef = useRef<HTMLInputElement>(null);
  const requestSequence = useRef(0);
  // Evidence toggle: restricts the whole page to purchase-backed or interest-backed people.
  const [evidence, setEvidence] = useState<"actual" | "intent" | null>(null);
  const [disabledSignalIds, setDisabledSignalIds] = useState<string[]>([]);
  const [extraSignalIds, setExtraSignalIds] = useState<string[]>([]);


  useEffect(() => {
    supabase.from("seed_chip").select("chip_label").then(({ data }) => {
      const labels = (data || []).map((c: any) => c.chip_label).filter(Boolean);
      if (labels.length) setChips(labels);
    });
  }, []);


  useEffect(() => {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Row[];
        if (Array.isArray(parsed) && parsed.length) setRows(parsed);
      }
    } catch {
      /* keep bundled dataset */
    }
  }, []);

  const [liveStats, setLiveStats] = useState<{ signals: number; partners: number } | null>(null);
  useEffect(() => {
    (async () => {
      const [{ count }, { data: p }] = await Promise.all([
        supabase.from("signal").select("master_signal_id", { count: "exact", head: true }),
        supabase.from("partner").select("partner_name"),
      ]);
      if (count) setLiveStats({ signals: count, partners: (p || []).length });
    })();
  }, []);

  const stats = useMemo(() => datasetStats(rows), [rows]);


  const onFile = async (f: File) => {
    setLoading(true);
    setResult(null);
    try {
      let text = "";
      if (/\.(xlsx|xls)$/i.test(f.name)) {
        const XLSX = await import("xlsx");
        const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
        text = XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
      } else {
        text = await f.text();
      }
      const parsed = parseCSV(text);
      if (parsed.length) {
        setRows(parsed);
        try {
          localStorage.setItem(LS_KEY, JSON.stringify(parsed));
        } catch {
          /* stays available for this session */
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const search = async (q: string, compiled?: ReturnType<typeof compilePlannerExpression>) => {
    if (!q.trim()) return;
    const sequence = ++requestSequence.current;
    setQuery(q);
    setResult(null);
    setPayload(null);
    setBasePayload(null);
    setPlanning(true);
    setPlanError(null);
    setFilters({ geo_tier: [], age_bucket: [], gender_bucket: [] });
    setEvidence(null);
    setDisabledSignalIds([]);
    setExtraSignalIds([]);
    try {
      const { data, error } = await supabase.functions.invoke("plan-audience", { body: compiled ? { query_ir: compiled } : { brief: q } });
      if (sequence !== requestSequence.current) return;
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (data?.refuse?.flag) {
        setResult(null);
        setPayload(null);
        setBasePayload(null);
        setPlanError(unavailableCopy());
        return;
      }
      setPayload(data);
      setBasePayload(data);
      setResult(toPlanResult(q, data));
    } catch (e) {
      if (sequence !== requestSequence.current) return;
      console.error("plan-audience failed", e);
      setResult(null);
      setPayload(null);
      setBasePayload(null);
      setPlanError(unavailableCopy());
    } finally {
      if (sequence === requestSequence.current) setPlanning(false);
    }
  };

  /* One recalculation path: ticks, added signals, filters and the evidence toggle
     are all restrictions of the same reading of the brief. No re-parse, no new search. */
  const recalc = async (next: {
    filters?: Filters;
    evidence?: "actual" | "intent" | null;
    disabled?: string[];
    extra?: string[];
  }) => {
    const sequence = ++requestSequence.current;
    const nextFilters = next.filters ?? filters;
    const nextEvidence = next.evidence !== undefined ? next.evidence : evidence;
    const nextDisabled = next.disabled ?? disabledSignalIds;
    const nextExtra = next.extra ?? extraSignalIds;
    setFilters(nextFilters);
    setEvidence(nextEvidence);
    setDisabledSignalIds(nextDisabled);
    setExtraSignalIds(nextExtra);
    const base = basePayload || payload;
    if (!base?.query_ir) return;
    setPlanning(true);
    setPlanError(null);
    try {
      const { data, error } = await supabase.functions.invoke("plan-audience", {
        body: {
          query_ir: base.query_ir,
          filters: nextFilters,
          evidence: nextEvidence,
          disabled_ids: nextDisabled,
          extra_ids: nextExtra,
          baseline: {
            people_reach: base.people_reach,
            actual_people: base.actual_people,
            intent_people: base.intent_people,
          },
        },
      });
      if (sequence !== requestSequence.current) return;
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (!data?.refuse?.flag) {
        setPayload(data);
        setResult(toPlanResult(query, data));
      } else {
        setResult(null);
        setPayload(null);
        setPlanError(unavailableCopy());
      }
    } catch (e) {
      if (sequence !== requestSequence.current) return;
      console.error("recalculation failed", e);
      setResult(null);
      setPayload(null);
      setPlanError(unavailableCopy());
    } finally {
      if (sequence === requestSequence.current) setPlanning(false);
    }
  };

  const partnerGroups = useMemo(() => {
    const map = new Map<string, typeof result.groups>();
    for (const g of result?.groups || []) {
      const partner = (g.partners || []).join(", ") || "Unattributed";
      map.set(partner, [...(map.get(partner) || []), g] as any);
    }
    return [...map.entries()]
      .map(([partner, items]) => ({
        partner,
        items,
        volume: items.reduce((s: number, x: any) => s + (x.volume || 0), 0),
      }))
      .sort((a, b) => b.volume - a.volume);
  }, [result]);

  const [collapsedPartners, setCollapsedPartners] = useState<string[]>([]);
  const togglePartner = (partner: string) =>
    setCollapsedPartners((prev) =>
      prev.includes(partner) ? prev.filter((p) => p !== partner) : [...prev, partner],
    );


  const toggleSignal = (signalId: string) =>
    recalc({
      disabled: disabledSignalIds.includes(signalId)
        ? disabledSignalIds.filter((id) => id !== signalId)
        : [...disabledSignalIds, signalId],
    });

  const toggleSuggestion = (signalId: string) =>
    recalc({
      extra: extraSignalIds.includes(signalId)
        ? extraSignalIds.filter((id) => id !== signalId)
        : [...extraSignalIds, signalId],
    });

  const applyFilters = (next: Filters, nextEvidence: "actual" | "intent" | null = evidence) =>
    recalc({ filters: next, evidence: nextEvidence });




  const build = () => {
    try {
      const compiled = compilePlannerExpression(expr);
      const label = compiled.anchors.map((anchor) => anchor.canonical).join(` ${compiled.join} `);
      void search(label, compiled);
    } catch (error) {
      setResult(null);
      setPayload(null);
      setBasePayload(null);
      setPlanError(error instanceof Error ? audienceAgentCopy(error.message) : unavailableCopy());
    }
  };

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <aside className="hidden w-60 shrink-0 flex-col border-r border-slate-200 bg-white p-5 lg:flex">
        <div className="mb-8">
          <div className="text-lg font-bold tracking-tight">GDE Platform</div>
          <div className="text-[11px] uppercase tracking-widest text-slate-400">Audience Intelligence</div>
        </div>
        <nav className="space-y-1 text-sm">
          {["Planning", "Segmentation", "Enrichment", "Activation"].map((n, i) => (
            <div key={n} className={`rounded-lg px-3 py-2 ${i === 0 ? "bg-gradient-to-r from-indigo-600 to-violet-600 font-semibold text-white shadow" : "text-slate-500 hover:bg-slate-100"}`}>
              {n}
            </div>
          ))}
        </nav>
      </aside>

      <main className="flex-1 overflow-x-hidden">
        <div className="mx-auto max-w-7xl px-6 py-10">
          {/* hero */}
          <div className="relative overflow-hidden rounded-3xl border border-slate-200 bg-white p-10 shadow-sm">
            <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-gradient-to-br from-indigo-400/30 to-cyan-300/30 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 left-1/3 h-72 w-72 rounded-full bg-gradient-to-br from-violet-400/20 to-fuchsia-300/20 blur-3xl" />
            <div className="relative">
              <div className="mb-3 inline-flex rounded-full border border-indigo-100 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">WPP Audience Intelligence Planning Platform</div>
              <h1 className="max-w-3xl bg-gradient-to-r from-slate-900 via-indigo-800 to-violet-700 bg-clip-text text-5xl font-extrabold leading-tight text-transparent">Ask The Cohort. Know The Scale.</h1>
              <p className="mt-4 max-w-2xl text-slate-600">
                Discover relevant cohorts across WPP’s partner data ecosystem, understand available audience scale, and identify usable audience signals across sectors.
              </p>
            </div>
          </div>

          {/* panel */}
          <div className="mt-6 rounded-3xl border border-slate-200 bg-white p-7 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex overflow-hidden rounded-xl border border-slate-200">
                {(["search", "build"] as const).map((t) => (
                  <button key={t} onClick={() => setTab(t)} className={`px-5 py-2 text-sm font-semibold ${tab === t ? "bg-gradient-to-r from-indigo-600 to-violet-600 text-white" : "bg-white text-slate-500 hover:bg-slate-50"}`}>
                    {t === "search" ? "Search Audience" : "Build Audience"}
                  </button>
                ))}
              </div>
            </div>

            {loading ? (
              <div className="mt-3 text-sm text-indigo-600">Loading dataset…</div>
            ) : liveStats ? (
              <div className="mt-3 rounded-xl bg-indigo-50 px-4 py-2 text-sm text-indigo-800">
                {liveStats.signals.toLocaleString()} catalogue signals · {liveStats.partners} partner sources · indicative demographic splits
              </div>
            ) : (
              <div className="mt-3 rounded-xl bg-indigo-50 px-4 py-2 text-sm text-indigo-800">
                Dataset loaded successfully · {stats.rows.toLocaleString()} rows · {stats.partners} partner sources · {stats.signals.toLocaleString()} audience signals
              </div>
            )}


            {tab === "search" ? (
              <>
                <div className="mt-5 text-lg font-semibold">What cohort are you looking for?</div>
                <div className="mt-3 flex gap-3">
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && search(query)}
                    placeholder="Search for audiences like premium skincare buyers, SUV intenders, UPI migration audience…"
                    className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3.5 text-sm outline-none focus:border-indigo-400 focus:bg-white"
                  />
                  <button
                    onClick={() => search(query)}
                    disabled={planning}
                    className="rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-7 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-200 hover:opacity-95 disabled:opacity-60"
                  >
                    {planning ? "Planning…" : "Find Scale"}
                  </button>
                </div>
                {planError && <div className="mt-3 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-800">{planError}</div>}
                <div className="mt-4 flex flex-wrap gap-2">
                  {chips.map((e) => (
                    <button key={e} onClick={() => search(e)} className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700">
                      {e}
                    </button>
                  ))}
                </div>

              </>
            ) : (
              <>
                <div className="mt-5 text-lg font-semibold">Compose your audience</div>
                <p className="mt-1 text-xs text-slate-500">Combine audience blocks with AND, OR and EXCLUDE. Modifiers and filters apply to the block or group they sit on.</p>
                <div className="mt-4">
                  <ExpressionEditor node={expr} onChange={setExpr} />
                </div>
                {planError && <div role="alert" className="mt-3 border-l-2 border-border pl-3 text-sm text-muted-foreground">{planError}</div>}
                <button onClick={build} disabled={planning} className="mt-4 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-7 py-3 text-sm font-semibold text-white shadow-lg shadow-indigo-200 hover:opacity-95">
                  Calculate Audience Scale
                </button>
              </>
            )}
          </div>

          {/* metrics */}
          <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { l: "Raw Signal Volume · Not Unique People", v: fmt(stats.vol) },
              { l: "Audience Signals", v: stats.signals.toLocaleString() },
              { l: "Partner Sources", v: String(stats.partners) },
              { l: "Geo Tiers Available", v: String(stats.tiers) },
            ].map((m) => (
              <div key={m.l} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="text-3xl font-bold text-slate-900">{m.v}</div>
                <div className="mt-1 text-xs font-medium uppercase tracking-wide text-slate-500">{m.l}</div>
              </div>
            ))}
          </div>

          {/* layers */}
          <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-6">
            {LAYER_CARDS.map((c) => (
              <div key={c.t} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className={`mb-3 h-9 w-9 rounded-xl bg-gradient-to-br ${c.g}`} />
                <div className="text-sm font-semibold">{c.t}</div>
                <div className="mt-1 text-xs text-slate-500">{c.d}</div>
              </div>
            ))}
          </div>

          {/* results */}
          {result && (
            <div className="mt-8 grid grid-cols-1 gap-6 xl:grid-cols-[62fr_38fr]">
              <div className="rounded-3xl border border-slate-200 bg-white p-7 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="text-xs uppercase tracking-wide text-slate-400">Available audience scale</div>
                    <div className="mt-1 text-2xl font-bold">{result.title}</div>
                    <div className="mt-3 bg-gradient-to-r from-indigo-600 to-cyan-500 bg-clip-text text-6xl font-extrabold text-transparent">{fmt(result.total)}</div>
                    <div className="mt-1 text-xs text-muted-foreground">Audience planning figures · not verified person-level counts</div>
                  </div>
                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      result.confidence === "High" ? "bg-indigo-50 text-indigo-700" : result.confidence === "Medium" ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {["High", "Medium", "Low"].includes(result.confidence)
                      ? `Planning confidence: ${result.confidence}`
                      : "Planning basis: Partner signals"}
                  </span>
                </div>

                {payload?.validation && (
                  <AgentExplanation key={`${result.title}-review`} title="WPP Audience Agent review">
                    <div className="font-medium">{payload.validation.status === "pass" ? "Review complete" : "Review complete · considerations to review"}</div>
                    {(payload.validation.reasons || []).map((reason: string, index: number) => <div key={index}>{audienceAgentCopy(reason)}</div>)}
                  </AgentExplanation>
                )}

                {payload && (
                  <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Base cohort</div>
                      <div className="mt-1 text-sm font-semibold text-slate-800">{payload.base_cohort}</div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Modifier</div>
                      <div className="mt-1 text-sm font-semibold text-slate-800">{payload.modifier_line}</div>
                    </div>
                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Dimensions</div>
                      <div className="mt-1 text-sm font-semibold text-slate-800">{payload.dimension_line}</div>
                    </div>
                  </div>
                )}

                {payload && (
                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => applyFilters(filters, evidence === "actual" ? null : "actual")}
                      className={`rounded-2xl border p-4 text-left transition ${
                        evidence === "actual"
                          ? "border-indigo-500 bg-indigo-50 ring-2 ring-indigo-200"
                          : "border-indigo-100 bg-indigo-50/60 hover:border-indigo-300"
                      }`}
                    >
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-indigo-500">Purchase-backed people</div>
                      <div className="mt-1 text-2xl font-bold text-slate-900">{fmt(Number(payload.actual_people) || 0)}</div>
                      <div className="mt-1 text-xs text-slate-500">
                        {evidence === "actual" ? "Filtering the page · click to clear" : "Seen buying or transacting"}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => applyFilters(filters, evidence === "intent" ? null : "intent")}
                      className={`rounded-2xl border p-4 text-left transition ${
                        evidence === "intent"
                          ? "border-violet-500 bg-violet-50 ring-2 ring-violet-200"
                          : "border-violet-100 bg-violet-50/60 hover:border-violet-300"
                      }`}
                    >
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-violet-500">Interest-backed people</div>
                      <div className="mt-1 text-2xl font-bold text-slate-900">{fmt(Number(payload.intent_people) || 0)}</div>
                      <div className="mt-1 text-xs text-slate-500">
                        {evidence === "intent" ? "Filtering the page · click to clear" : "Showing interest or affinity"}
                      </div>
                    </button>
                  </div>
                )}

                {payload && (
                  <div className="mt-5 space-y-3 rounded-2xl border border-slate-200 p-4">
                    <div className="text-sm font-semibold text-slate-700">Narrow this audience {planning && <span className="text-xs font-normal text-indigo-500">· updating…</span>}</div>
                    <FilterPills label="Geo tier" options={GEO_OPTS} selected={filters.geo_tier} onChange={(v) => applyFilters({ ...filters, geo_tier: v })} />
                    <FilterPills label="Age band" options={AGE_OPTS} selected={filters.age_bucket} onChange={(v) => applyFilters({ ...filters, age_bucket: v })} />
                    <FilterPills label="Gender" options={GENDER_OPTS} selected={filters.gender_bucket} onChange={(v) => applyFilters({ ...filters, gender_bucket: v })} />
                  </div>
                )}

                <div className="mt-7 flex flex-wrap items-baseline justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-700">Matched Audience Signals</div>
                  <div className="text-xs font-medium text-slate-500">
                    {result.groups.filter((g) => !disabledSignalIds.includes(g.key)).length} of {result.groups.length} signals in the scale
                    {extraSignalIds.length ? ` · ${extraSignalIds.length} added from expand selection` : ""}
                  </div>
                </div>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="text-xs uppercase tracking-wide text-slate-400">
                        <th className="w-10 pb-2"><span className="sr-only">Use signal</span></th>
                        <th className="pb-2">Audience Signal</th>
                        <th className="pb-2">Type</th>
                        <th className="pb-2">Sector</th>
                        <th className="pb-2">Layer</th>
                        <th className="pb-2">Partner Sources</th>
                        <th className="pb-2 text-right">Scale</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {partnerGroups.map((pg) => {
                        const open = !collapsedPartners.includes(pg.partner);
                        const live = pg.items.filter((g: any) => !disabledSignalIds.includes(g.key)).length;
                        return (
                          <React.Fragment key={pg.partner}>
                            <tr className="bg-slate-50/80">
                              <td className="py-2.5">
                                <button
                                  type="button"
                                  onClick={() => togglePartner(pg.partner)}
                                  aria-label={`${open ? "Collapse" : "Expand"} ${pg.partner}`}
                                  className="flex h-5 w-5 items-center justify-center rounded text-slate-500 hover:bg-slate-200"
                                >
                                  {open ? "−" : "+"}
                                </button>
                              </td>
                              <td colSpan={5} className="py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-600">
                                {pg.partner} · {live} of {pg.items.length} signals
                              </td>
                              <td className="py-2.5 text-right text-xs font-semibold text-slate-600">{fmt(pg.volume)}</td>
                            </tr>
                            {open && pg.items.map((g: any) => {
                              const off = disabledSignalIds.includes(g.key);
                              return (
                                <tr key={g.key} className={`hover:bg-slate-50 ${off ? "opacity-45" : ""}`}>
                                  <td className="py-3">
                                    <input
                                      type="checkbox"
                                      checked={!off}
                                      onChange={() => toggleSignal(g.key)}
                                      aria-label={`Use ${g.label}`}
                                      className="h-4 w-4 accent-indigo-600"
                                    />
                                  </td>
                                  <td className="max-w-[260px] truncate py-3 pl-4 font-medium text-slate-800">{g.label}</td>
                                  <td className="py-3">
                                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                      g.klass === "Actual" ? "bg-indigo-50 text-indigo-700" : "bg-violet-50 text-violet-700"
                                    }`}>
                                      {g.klass === "Actual" ? "Purchase" : "Interest"}
                                    </span>
                                  </td>
                                  <td className="py-3 text-slate-600">{g.sector}</td>
                                  <td className="py-3 text-slate-600">{g.layer}</td>
                                  <td className="py-3 text-slate-600">{g.partners.join(", ")}</td>
                                  <td className="py-3 text-right font-semibold">{fmt(g.volume)}</td>
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        );
                      })}
                      {!result.groups.length && (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-slate-500">
                            No matching audience signals found. Try a broader cohort description.
                          </td>
                        </tr>
                      )}
                    </tbody>

                  </table>
                </div>

                {result.groups.length > 0 && result.groups.every((g) => disabledSignalIds.includes(g.key)) && !extraSignalIds.length && (
                  <div className="mt-3 rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-800">Tick at least one signal.</div>
                )}

                {Array.isArray(payload?.suggested_signals) && payload.suggested_signals.length > 0 && (
                  <div className="mt-7 rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 p-5">
                    <div className="text-sm font-semibold text-slate-700">Expand selection</div>
                    <p className="mt-1 text-xs text-slate-500">
                      Similar catalog signals that are not in the matched table. Tick one to add its people to the scale.
                    </p>
                    <div className="mt-4 space-y-2">
                      {payload.suggested_signals.map((s: any) => {
                        const on = extraSignalIds.includes(s.master_signal_id);
                        return (
                          <label
                            key={s.master_signal_id}
                            className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 transition ${
                              on ? "border-indigo-400 bg-indigo-50" : "border-slate-200 bg-white hover:border-indigo-300"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => toggleSuggestion(s.master_signal_id)}
                              className="h-4 w-4 accent-indigo-600"
                            />
                            <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{s.audience_signal}</span>
                            <span className="hidden text-xs text-slate-500 sm:block">{s.partner_sources}</span>
                            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                              s.klass === "Actual" ? "bg-indigo-50 text-indigo-700" : "bg-violet-50 text-violet-700"
                            }`}>
                              {s.klass === "Actual" ? "Purchase" : "Interest"}
                            </span>
                            <span className="w-20 text-right text-sm font-semibold text-slate-800">{fmt(Number(s.scale) || 0)}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}


              </div>

              <div className="space-y-6 rounded-3xl border border-slate-200 bg-white p-7 shadow-sm">
                <div className="text-lg font-semibold">Audience Split</div>
                <Bars title="Geo-tier split" data={result.geo} />
                <Bars title="Age-band split" data={result.age} />
                <Bars title="Gender split" data={result.gender} />
                <AgentExplanation key={`${result.title}-explanation`} title="How WPP Audience Agent built this audience">
                  <p>{result.notes}</p>
                  <div>Partner sources: {result.partners.join(", ") || "—"}</div>
                  <p>Age, gender and geo-tier splits follow the selected signals’ source percentages. Combined cuts use independence assumptions; partial age-band cuts use a uniform-distribution assumption.</p>
                </AgentExplanation>
              </div>

              <div className="xl:col-span-2">
                <AudienceStrategy payload={payload} brief={result.title} />
              </div>
            </div>
          )}

        </div>
      </main>
    </div>
  );
}
