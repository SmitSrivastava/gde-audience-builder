# Architecture rules

- Keep audience arithmetic deterministic and separate from Gemini semantic review; AI may flag evidence but must never invent reach or demographic percentages.
- Treat unsupported geography, ambiguous constraint scope, missing evidence and incomplete model responses as explicit unavailable results rather than silently broader cohorts.
- Version planner caches and semantic evidence reviews independently; candidate fingerprints must invalidate reviews when source signals change.
- Keep planner reliability helpers in the shared edge-function directory with executable Deno regression tests so parser and scorer enforce the same contracts.
- Use per-signal source demographic marginals, not the legacy shared-template cell table; explicitly label multidimensional independence assumptions and partial-age interpolation.
- Compile supported audience editor shapes into the live planner contract; never use the bundled local sizing engine as a fallback for unvalidated requests.
- Keep planner presentation separate from raw provider diagnostics while retaining neutral availability notices and planning assumptions, so copy changes never change sizing or imply verified person-level measurement.
- Planner rule, configuration and raw catalogue tables are backend-only with no client policies; verify permissions using the database regression test so public planning cannot mutate or expose raw rules.
- Public catalogue screens use a fixed read-only metadata function through the shared frontend helper, exposing only counts, partner names, query examples and field names so table protection does not break planner discovery.