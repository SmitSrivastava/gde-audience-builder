# Audience planner reliability

## Implemented
- Gemini-grounded category retrieval and per-row direct/proxy/dimension/unrelated review, with fingerprinted cached decisions.
- Specific personas retained rather than expanded to whole sectors; payer, loan and institution-affinity proxies excluded from student participation.
- Source-specific geo/age/gender percentages replace the legacy cell table’s shared demographic template. Joint slices explicitly assume independence.
- Named city/region requests unavailable when measured breakdowns are missing; no city-to-tier or region-to-national substitutions.
- Page filters retain brief restrictions. Conflicting filters are unavailable rather than broadening the result.
- Identical operands, numeric income partitions, containing ranges, population bounds, evidence bounds and age thresholds checked deterministically.
- No arbitrary modifier multiplier; exact named modifier evidence required.
- Gemini pre-display review cannot invent or change reach. Failed review does not reveal an unvalidated estimate.
- Live composer path replaces local arithmetic; unsupported nested/scoped shapes are explicitly unavailable.
- No local fallback estimates or stale asynchronous responses after failed requests.

## Verification
38 Deno tests passed, including 100 normalization paraphrases inside one test.
Live page verified income above 20 LPA at 33.67M, female subset at 7.91245M, student-oriented evidence at approximately 89.65% under 29, premium skincare at 2.338M, and unsupported South India request without a replacement number. No browser runtime errors observed.
Live grouped OR: quick-commerce energy drinks 430,483; sports-nutrition buyers 5,653,459; union 6,032,284. Union bounded by max(A,B) and A+B and repeated request returned identical reach.

## Remaining limitations
- Catalogue: 4,071 aggregate signals. Source counts are reliability-weighted estimates, not verified person-level membership.
- Student evidence describes admission/preparation intent, not certified current enrolment.
- Regional/city data, exact income cuts inside source bands, and exact ages inside the open-ended 47+ bucket are missing.
- No certified full taxonomy with compatible partner universe, timeframe and measurement definitions. Gemini reviews help but cannot prove arbitrary parent/child relationships.
- Three-or-more-set overlap is modelled; pairwise correlation estimates cannot establish a globally associative person-level set system.
- Different filters/exclusions per OR branch and nested groups are explicitly unavailable pending scoped/joint measurement support.
- Legacy source cell table remains unchanged for other consumers; this planner uses source marginals instead.
- Source data was not independently revalidated with partners. Universal query coverage and exact real-world accuracy are not claimed.
- Authentication/rate-limit security work and hosting/domain changes are outside this reliability change.