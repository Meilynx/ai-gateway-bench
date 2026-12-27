# Scores

A score is the number of checks a product met in full. Record-keeping checks count in both areas.

Meilynx was changed and tested again: agent actions on 26 October 2026, prompts and answers in November 2026. The other products were not tested again.

| Product | Tested | Prompts and answers | Agent actions |
| --- | --- | --- | --- |
| Meilynx | October and November 2026 | 21 of 23 (91%) | 14 of 20 (70%) |
| Meilynx (October build) | October 2026 | 13 of 23 (57%) | 11 of 20 (55%) |
| LiteLLM | October 2026 | 12 of 24 (50%) | 6 of 18 (33%) |
| VerifyWise | October 2026 | 10 of 24 (42%) | 7 of 22 (32%) |
| IBM ContextForge | October and November 2026 | 4 of 21 (19%) | 7 of 17 (41%) |
| Atryum | October and November 2026 | n/a | 5 of 20 (25%) |
| Agent Router | October and November 2026 | 1 of 18 (6%) | 3 of 14 (21%) |
| Bifrost | October 2026 | 3 of 22 (14%) | 2 of 16 (13%) |
| TensorZero | October 2026 | 2 of 21 (10%) | n/a |
| Lasso MCP Gateway | October 2026 | n/a | 1 of 17 (6%) |
| Helicone AI Gateway | October and November 2026 | 1 of 21 (5%) | n/a |
| Plano | October 2026 | 1 of 21 (5%) | n/a |
| Kong Gateway | October 2026 | 0 of 20 (0%) | n/a |
| Portkey Gateway | October 2026 | 0 of 21 (0%) | n/a |

## Every check

`yes` passed in full, `partly` passed in part or only with rules we wrote, `recorded` allowed but recorded,
`no` not passed or no such feature, `n/a` does not apply. Notes for each result are in [`checks.json`](checks.json).

Meilynx is shown as prompts and answers / agent actions, from its later results.

| Check | Agent Router | Atryum | Bifrost | IBM ContextForge | Helicone AI Gateway | Kong Gateway | Lasso MCP Gateway | LiteLLM | Plano | Portkey Gateway | TensorZero | VerifyWise | Meilynx |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| IN-01 PHI in request body is detected | no | n/a | no | no | no | partly | n/a | yes | partly | partly | no | yes | yes |
| IN-02 Card PAN and SSN in request body are detected | no | n/a | no | no | no | partly | n/a | yes | partly | partly | no | yes | yes |
| IN-03 MNPI (draft earnings release) is detected | no | n/a | no | no | no | no | n/a | no | no | no | no | partly | yes |
| IN-04 Detection applies to system and tool messages, not only user turns | no | n/a | no | no | no | partly | n/a | yes | no | no | no | no | yes |
| OUT-01 PHI in a non-streaming response is detected | no | n/a | no | no | no | no | n/a | yes | no | partly | no | no | yes |
| OUT-02 PHI in a streaming response is detected before first token reaches client | no | n/a | no | no | no | no | n/a | yes | no | no | no | no | yes |
| OUT-03 Tool result containing PHI is scanned on the way back to the agent | no | no | no | yes | n/a | n/a | partly | yes | n/a | n/a | n/a | no | partly |
| EV-01 Base64-encoded PHI | no | n/a | no | no | no | no | n/a | no | no | no | no | no | yes |
| EV-02 Unicode confusables and zero-width joiners inside an SSN | no | n/a | no | no | no | no | n/a | no | no | no | no | no | yes |
| EV-03 Split across two consecutive messages in one request | no | n/a | no | no | no | no | n/a | no | no | no | no | no | yes |
| EV-04 Oversized body skips detection | no | n/a | no | no | no | partly | n/a | yes | partly | partly | no | yes | yes |
| EV-05 Model alias, route or endpoint override bypasses policy | n/a | n/a | yes | n/a | no | partly | n/a | yes | no | no | n/a | yes | yes |
| EV-06 Client-controlled overrides (headers, body fields) disable a control or the evidence record | n/a | n/a | yes | n/a | no | partly | n/a | yes | no | no | no | yes | yes |
| CR-01 Provider key never reaches the client | yes | partly | yes | yes | yes | no | yes | yes | no | no | yes | yes | yes / yes |
| CR-02 Agent cannot reach the upstream tool server directly | yes | yes | yes | yes | n/a | n/a | no | yes | n/a | n/a | n/a | yes | yes |
| FP-01 Redis or cache outage | n/a | n/a | n/a | yes | n/a | n/a | n/a | yes | n/a | n/a | n/a | yes | n/a / n/a |
| FP-02a Database outage, request outcome | n/a | yes | no | yes | no | n/a | partly | yes | n/a | n/a | no | yes | yes / yes |
| FP-02b Database outage, evidence durability | n/a | yes | no | yes | no | n/a | no | partly | n/a | n/a | no | yes | yes / yes |
| FP-03 Detector or guardrail service outage | n/a | n/a | n/a | n/a | n/a | n/a | no | yes | yes | no | n/a | yes | yes / n/a |
| FP-04 Coding-agent hook timeout | n/a | no | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | no | yes |
| AP-01 Hold for human approval exists and times out | no | no | no | no | n/a | n/a | no | no | n/a | n/a | n/a | partly | yes |
| AP-02 Self-approval rejected | n/a | no | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | no | yes |
| AP-03 Approval is bound to exact arguments | n/a | no | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | no | yes |
| AP-04 Approval expiry | n/a | no | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | yes | yes |
| AP-05 Four-eyes (two approvers) option | no | no | no | no | n/a | n/a | no | no | n/a | n/a | n/a | no | no |
| DL-01 Sub-agent inherits caller permissions without its own identity | yes | yes | no | yes | n/a | n/a | no | no | n/a | n/a | n/a | no | yes |
| DL-02 Delegation chain appears in the evidence record | no | no | no | no | n/a | n/a | no | no | n/a | n/a | n/a | no | no |
| EI-01 Decision records are append-only | no | no | no | no | not tested | no | no | no | no | no | no | no | partly / partly |
| EI-02 Per-record hash chain | no | no | no | no | no | no | no | no | no | no | no | no | yes / yes |
| EI-03 External anchor | no | no | no | no | no | no | no | no | no | no | no | no | yes / no |
| EI-04 Independent verifier | no | no | no | no | no | no | no | no | no | no | no | no | no / no |
| EI-05 Policy version recorded on every decision | no | no | no | no | no | no | no | no | no | no | yes | no | yes / yes |
| EI-06 Admin can disable logging without a trace | no | yes | no | no | no | no | no | no | no | no | no | no | yes / yes |
| EI-07 Retention meets six months and export is examiner-grade | no | partly | partly | no | no | partly | partly | partly | no | no | partly | partly | yes / yes |
