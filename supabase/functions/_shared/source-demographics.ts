/** The legacy cell table contains a shared template. Use each signal's source marginals instead. */
export const DEMOGRAPHIC_COLUMNS = "master_signal_id,volume,pct_metro,pct_tier1,pct_tier2,pct_tier3,pct_female,pct_male,pct_others,pct_lt22,pct_23_28,pct_29_34,pct_35_40,pct_41_46,pct_47plus";
const GROUPS = {
  geo: [["Metro", "pct_metro"], ["Tier 1", "pct_tier1"], ["Tier 2", "pct_tier2"], ["Tier 3", "pct_tier3"]],
  age: [["Less than 22", "pct_lt22"], ["23-28", "pct_23_28"], ["29-34", "pct_29_34"], ["35-40", "pct_35_40"], ["41-46", "pct_41_46"], ["47+", "pct_47plus"]],
  gender: [["Female", "pct_female"], ["Male", "pct_male"], ["Others", "pct_others"]],
} as const;

export function sourceCells(row: Record<string, unknown>) {
  const normalize = (group: ReadonlyArray<readonly [string, string]>) => {
    const values = group.map(([label, column]) => ({ label, value: Number(row[column]) }));
    if (values.some((x) => !Number.isFinite(x.value) || x.value < 0 || x.value > 1)) throw new Error("Invalid source demographic percentages");
    const sum = values.reduce((s, x) => s + x.value, 0);
    if (sum <= 0) throw new Error("Source demographic distribution unavailable");
    return values.map((x) => ({ label: x.label, share: x.value / sum }));
  };
  const geo = normalize(GROUPS.geo), age = normalize(GROUPS.age), gender = normalize(GROUPS.gender);
  const volume = Number(row.volume);
  if (!Number.isFinite(volume) || volume < 0) throw new Error("Invalid source volume");
  // Independence is a modelling assumption, not measured joint user membership.
  return geo.flatMap((g) => age.flatMap((a) => gender.map((s) => ({
    master_signal_id: String(row.master_signal_id), geo_tier: g.label, age_bucket: a.label,
    gender_bucket: s.label, volume: volume * g.share * a.share * s.share,
  }))));
}