# Functional regression decision ledger

Founder decisions are recorded in `docs/PRODUCT_DECISIONS_2026-10-25.md`. The later release contracts for message deletion and Needl activity are recorded in `docs/FIX_CHECKLIST_2026-11-08.md`.

| Question | Decision needed | Status | Safe verified scope pending decision |
|---|---|---|---|
| Q1 | Whether edit/delete changes channel preview, quote snapshots and thread aggregates | RESOLVED | Quotes retain their snapshot on edit. Delete for everyone permanently removes the message, updates quoted text and the channel preview, and recalculates the aggregate when a reply is deleted. |
| Q2 | Expanded conversation copy graph, 500-item cap, timezone and source references | RESOLVED | Phone local `todayStart`; no 500-cap on expand all; remap thread/quote IDs; the newly appended member-added activity is the new Needl preview. |
| Q3 | Draft handoff visibility across received list, detail, history and search | RESOLVED | Draft handoffs are author-only. |
| Q4 | Stable cursor contract for space handoffs ordered by shiftDate and ID | RESOLVED | Sort by shiftDate with `_id` cursor; no duplicates. |
| Q5 | Supported local/provider media formats and complete upload-to-message pipeline | RESOLVED | Trust filename extension for octet-stream; video supported; full local upload→message; never surface raw Cloudinary URLs. |
| Q6 | Referenced media deletion, retention and dangling-reference UX | RESOLVED | Replace avatar auto-deletes old file; deleted media allowed; show Message/Image deleted. |
| Q7 | Idempotency/atomicity for concurrent creation, response loss and partial accept | RESOLVED | Accept recovers DM; one group DM per membership; lost send dedupes/waits for ack; 401 recoverable refresh. |
| Q8 | Availability note/until convergence in socket payload | RESOLVED | Socket presence note/until must match REST. |
| Q9 | Quiet-hour timezone and disabled-emergency push policy | RESOLVED | Quiet hours use server timezone. |
| Q10 | Immediate room eviction on membership removal | RESOLVED | Immediate room eviction; banner You left / Removed by; history readable, composer disabled. |
| Q11 | Draft/bookmark/recent/cache scope across logout and account switch | RESOLVED | Per-account isolation; clear local leftovers on logout/switch. |
| Q12 | Handoff acknowledgement wording and local-day overdue labels | RESOLVED | Phone local midnight labels; wording OK; server status unchanged. |
| Q13 | Forwarded message-link target and media forwarding contract | RESOLVED | Deep link opens chat/message when logged in; login when logged out. |
| Q14 | Pending approval/admin setting UX without management routes | RESOLVED | Join shows Pending; admin list + approve; approved user enters channels. |


## Reconciliation on 14 December 2026

The catalog frozen at 187 cases keeps its original ID order. The approved product contracts from 459c7a7 are recorded at application revision `66c394ad4a6fc3317d5439077c2b94890139eba2`.

| Case | Fields | Prior contract | Recorded contract |
|---|---|---|---|
| FR-SOC-01 | actions, expected | A user has one reaction. A new emoji replaces it. | A user can keep several emojis. Toggling the same emoji removes that reaction only. Compare emitted and stored reactions. |
| FR-NOT-01 | expected | An ordinary notification is suppressed while viewing the channel. | Ordinary messages still send a phone push while viewing, without a new Alerts row. Emergency alerts and sender exclusion are preserved. |
| FR-LINK-01 | expected | Forwarding builds a text payload containing attribution, source link, body and media URL. | The server copies authorized source content and preserves attribution. A retry reuses one key and a failed send leaves the sheet open. |

The previous digest was `69275f594fb0861fbf699e34bf483ba4abf981026585b3ff633f04b4a55ffc74`.
The new digest is `66cc84c953226358826983599b9ff1778aadcd7ba3001aa9a565c185ee8bf81a`.
Both are SHA-256 of the UTF-8 JSON.stringify of the first 187 rows. No other field or ID changed in the pinned range.

## Existing-case reconciliation

The prior reviewed snapshot is commit 29fa679359dd3c3f5409175c9976269d5329812a. Repository history retains the exact earlier text, including the original accepted-DM BLOCKED notes. The update reconciles those three notes with current executable assertions. It also aligns SPC-03/06, REQ-03/05, DM-09, MSG-08, HOF-05/07/12, MED-02/06/07, PUSH-03, RT-03, SRCH-03, NAV-02, LINK-01/02 and JRN-04 with the resolved decisions and tested behavior. The before and after values are in the paired catalog diff. The 187 IDs and their order are unchanged. The reviewed digest moves from 66cc84c953226358826983599b9ff1778aadcd7ba3001aa9a565c185ee8bf81a to 16cb436aa3ac4c725bdbfa08c6e8a06ec9944a93514c3ea7a704b53c3d5928c6.
