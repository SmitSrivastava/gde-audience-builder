# Selected catalogue access fixes

## Rule
Visitors and ordinary signed-in users must not read or change raw catalogue records; audience discovery may show only the approved read-only summary.

## Checked surfaces

| Place | Code reviewed / result |
| --- | --- |
| Audience planner examples, signal counts and partner counts | Replaced three direct table reads with the fixed metadata summary. Live query and metadata response verified in the browser. |
| Segmentation audience creation | Replaced direct attribute-table reads with summary field names. All 15 catalogue field choices verified in the browser. |
| Admin attribute catalogue | Removed unrestricted replacement/deletion and raw value/synonym reads. Now shows counts and field names only. Refresh verified in the browser. |
| Planner search, selected-signal recalculation and demographic slicing | Reviewed the backend service client and all table-read call sites in the planner. They use trusted backend access; a live college-student search still succeeded after protections. |
| Natural-language segmentation interpreter | Read its implementation; it reads attribute values through a trusted backend client. No access changes needed for this selected finding. This flow was not run. |
| Embedding backfill job | Read its implementation; it reads signals and writes embeddings through trusted backend access. Direct client execution of the embedding-write database function was already revoked and remains revoked. Job execution/authentication is outside the four selected table-policy findings and was not changed or run. |
| Audience strategy | Reviewed its request-based implementation; it does not directly read these four tables. No changes made. |
| Database similarity search | Read the database definition: caller-permission execution means revoked signal-table access blocks direct client retrieval. Backend retrieval remains allowed. |
| Database public metadata | Read the definition and tested the response: only six approved keys (counts, partner names, query examples and field names); fixed search path, no arguments, no writes. |
| Database embedding setter | Read the definition and privileges: trusted-backend-only execution. Regression tests verify ordinary clients cannot call it. |
| Other catalogue/partner displays | Searched all frontend table-access call sites. The segmentation partner strip and dashboard use bundled demonstration data rather than these database tables; they were left unchanged. |

## Verification

- Executed both SQL regression files: all 26 protected tables deny 208 client CRUD permissions and retain 104 trusted-backend CRUD permissions.
- Browser API checks confirmed anonymous raw reads fail on all four selected tables while the approved summary returns 4,071 signals, seven partners and 52 attribute values.
- Live planner search, catalogue refresh and segmentation field discovery passed.
- Basic security re-scan returned no findings. This is not a deep code audit or penetration test.
- No catalogue rows, example data or settled business records were changed; only the selected access controls and their consuming screens changed.