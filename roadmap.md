# Roadmap

## Selected database security findings
- [x] Restrict 22 internal rule/configuration tables to trusted backend services and verify permissions
- [x] Restrict signal, partner, seed_chip and attribute_catalog; preserve read-only planner summaries and block unrestricted catalogue changes

## Planner reliability
- [x] Ground each query in reviewed signal roles; exclude unrelated/proxy rows
- [x] Validate supported dimensions and scoped Boolean requests without silently broadening
- [x] Add identity, exclusion, numeric-partition, evidence and filter guardrails
- [x] Add Gemini pre-display review that cannot invent or rewrite counts
- [x] Run 38 unit tests and live UI regressions; document source-data limitations
- [ ] Verified regional/city sizing — blocked by missing source geography distributions
- [ ] Exact unique-person intersections and nested scoped estimates — blocked by missing identity/joint-overlap data
- [ ] Certified full concept hierarchy and cohort definitions — requires partner-approved ontology metadata; Gemini classification is not certification

- [x] Normalize equivalent audience phrases before Gemini and caching
- [x] Canonicalize QueryIR and deterministic retrieval identity
- [x] Deploy parser and planner with fresh cache versions
- [x] Verify 100 paraphrases plus existing audience regressions
- [x] Correct AND, OR, and exclusion audience algebra
- [x] Reconcile purchase-backed and interest-backed totals
- [x] Add Boolean regression coverage and deploy fresh cache versions
- [x] Verify repeated live planner scenarios and page controls
- [x] Keep each anchor's A and B populations identical in standalone and combined queries
- [x] Use AND as the sole overlap source for total, purchase, and interest independently
- [x] Derive OR exactly as A + B - AND and NOT exactly as A - AND
- [x] Add executable validation for every requested Boolean invariant
- [x] Verify live: Party, Dineout, AND, OR, NOT, plus purchase and interest values
- [x] Show every contributing signal (60 per audience) grouped by data partner with expandable rows
