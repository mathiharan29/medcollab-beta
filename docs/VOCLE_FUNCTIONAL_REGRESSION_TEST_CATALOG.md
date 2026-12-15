# Vocle functional regression testcase catalog

Design revision: 8 October 2026. Questions Q1–Q14 are defined in the [decision ledger](../tests/functional-regression/contracts/decisions.md). IDs are immutable. Cases are specifications, not executed results.

## How to implement each row

Each row specifies title/function, actions, observable expected result, tier/priority, coverage and clarification. The section's fixture/preconditions, dependencies and source references apply to **every row in that section**, unless overridden in the row. This inheritance avoids repeating setup and makes each specification complete. Ordered semicolon-separated actions are executed left to right. Each input boundary table is one case with named subchecks; reset the affected fixture between invalid variants.

**Universal assertions for NEW cases (retained sanity assertions remain frozen):** for every successful mutation, independently GET the affected resource/list and inspect DB where no read endpoint exists; compare IDs, field values and cardinalities, not only status. For rejected actions, snapshot affected collections before/after and assert no unintended mutation. Exceptions involving documented partial operations have a Q marker and do not assume atomicity. For socket expectations subscribe before mutation, await authentication/join acknowledgement, correlate resource and actor IDs, then poll persistence with a bounded deadline. No arbitrary sleeps, no retry-until-green mutations. Absence checks require a positive control and a bounded observation window after side-effect completion.

**Tier/feasibility:** B = real backend HTTP/Mongo/Socket automation, feasible with local fixtures; F = Flutter unit/widget/integration, feasible with fake repository/platform channels and controlled clocks; D = device automation requiring emulator/OS input harness. `Qn` marks an unresolved oracle: record current result separately and resolve before enforcing the disputed expectation. Unmarked cases require no product clarification. Priority P0 = core journey/data continuity, P1 = important regression, P2 = secondary behavior. NEW distinguishes added catalog cases from retained sanity; `partial:` names supporting existing coverage, not a duplicate completed test.

**Fixture profiles:**

- **U:** fresh database `vocle_regression_<run>_<module>` on isolated loopback, users A/B/C/D/E with reserved fictional phones +12025550101–105, OTP_BYPASS=false and captured fake SMS/widget responses. A owns S, B/C ordinary members; D unrelated and opts into requests only when stated; E unrelated/default opt-out. Users onboarded except authentication cases. Boundary group-size tests add synthetic users F–K. Use a separate S2 for lifecycle/destructive steps. No real patient/phone/provider data.
- **C:** U plus S default general/emergency/academics, custom public X, private Y with A only; pair DM A/B after accepted request; independent group A/B/C; two distinct roots r1/r2 and reply t1 with unique markers. Seed accepted prerequisite records only in independent component cases; journey cases must create through APIs.
- **H:** U+C plus draft A→B in S/general, fixed shift date 2030-01-02, night shift, patient `{bedNumber:'T1',ward:'Synthetic',clinicalAlias:'Case Alpha',status:'stable',notes:'review marker',pendingTasks:['check marker'],isFlagged:false}`, empty attachments. Create through POST /api/handoffs; retain returned patient/handoff IDs.
- **N:** C plus A and B sockets, B out of channel unless stated, notifications cleared only during fixture setup; stub push transport captures requests without network. Seed extra dated notifications for paging only.
- **M:** U plus valid tiny PNG, PDF and MP4 fixture bytes, unique filenames and SHA-256; local storage volume. Provider-path cases run a separate process with a test-owned SDK/transport fake, dummy config and no egress. Do not fetch inert Cloudinary URLs.
- **F0:** fresh Flutter dependencies, authenticated A, fake API/repositories/socket streams, isolated preferences/secure-storage doubles, deterministic IDs/times. Recreate service/widget to verify persistence. Real backend is required only for D journeys.
- **D0:** test build on emulator/device, local synthetic backend and seeded identities, injectable OS notification/picker events, no production configuration; record OS/build/device and backend SHA. Restart app without deleting storage for persistence checks.

Backend route files beside controllers are the authoritative method/path contracts. Exact boundary lengths below come from validators/models. Assertions of an intended invariant that conflicts with source are explicitly Q-marked; do not encode the defect as desired behavior.

## Retained sanity cases: 48 unchanged IDs

All rows below: coverage **EXISTING**, tier **B**, priority **P0**, feasible using existing harness; dependencies are their group fixture and earlier resources explicitly used in actions. Preserve existing source assertions verbatim, including failures. These rows summarize the existing executable definitions; adding stronger assertions belongs under new IDs. Each group links its exact implementation, which supplies literal request payloads and response assertions.

### Authentication and profiles — U; source tests/sanity/src/authentication-scenarios.js and B/features/auth, B/features/users

| ID | Title, ordered actions and expected business result |
|---|---|
| authentication-and-profiles-01 | Request OTP; inspect hashed record; verify captured code; assert new verified user, access/refresh tokens and persisted identity. |
| authentication-and-profiles-02 | Request/verify again for same phone; assert same user ID and isNewUser=false. |
| authentication-and-profiles-03 | Submit wrong code then correct captured code; first rejects, second yields token. |
| authentication-and-profiles-04 | Reuse consumed code; reject and do not create another user. |
| authentication-and-profiles-05 | Update onboarding name/institution; GET me; assert onboarded and exact profile values. |
| authentication-and-profiles-06 | Refresh with missing token then valid token; missing gives 401; use returned access token on me. |
| authentication-and-profiles-07 | Register device twice; DB has one token; logout removes it; fake widget-token exchange returns access token. |

### Spaces/channels — U, isolated S2; source tests/sanity/src/spaces-and-channels-scenarios.js and B/features/spaces, B/features/channels

| ID | Title, actions and expected result |
|---|---|
| spaces-and-invitations-01 | Create department space; assert owner membership and general/emergency/academics defaults. |
| spaces-and-invitations-02 | Preview invite as B; join; GET spaces/detail/members; assert B membership and returned channels. |
| spaces-and-invitations-03 | Repeat B join; expect 409 without duplicate membership. |
| spaces-and-invitations-04 | Rename S2 and rotate invite; reread name/new code; old invite preview gives 404. |
| spaces-and-invitations-05 | B leaves, owner removes C, owner tries leaving; final list only A, owner leave gives 400. |
| channels-01 | Create public channel, duplicate create gives 409, rename; mutation response contains new name. |
| channels-02 | Create private channel as A; GET creator detail returns same ID. |
| channels-03 | Send in custom channel, archive; messages retained in DB, message GET gives 403, active list excludes channel; default archive gives 400. |

### Messaging — C; source tests/sanity/src/messaging-scenarios.js and B/features/messages, B/features/channels, B/features/users/getNeedl

| ID | Title, actions and expected result |
|---|---|
| messaging-and-needl-01 | Send text A→general; B reads text/sender; detail contains matching lastMessage preview. |
| messaging-and-needl-02 | Send three roots; page limit=2 then before cursor; ordered roots have no overlap. |
| messaging-and-needl-03 | Quote prior message via replyToId; assert mutation response replyTo ID/text; independent persistence is added in FR-MSG-03. |
| messaging-and-needl-04 | Reply to root; immediately read root count/lastReply, thread and Needl; assert root/reply. This immediate read can race asynchronous updates. |
| messaging-and-needl-05 | Subscribe, edit text, delete it; assert update/delete events and permanent removal from MongoDB. |
| messaging-and-needl-06 | Toggle reaction on/off; pin/unpin; assert response reaction and pin arrays; independent persistence added under FR-SOC. |
| messaging-and-needl-07 | Empty text fails; send normal-priority text in emergency channel; stored priority is emergency. |

### Requests/conversations — U+C; source tests/sanity/src/message-requests-and-conversations-scenarios.js and B/features/message-requests, B/features/channels

| ID | Title, actions and expected result |
|---|---|
| message-requests-01 | Enable D requests; lookup, create/repeat A→D, read both directions/count; same request ID and recipient notification. Historical FAIL. |
| message-requests-02 | D accepts preceding request; assert accepted, DM listed for both, peer=A, sender acceptance notification names channel. Historical FAIL. |
| message-requests-03 | Create separate A→E eligible request; E declines; count decreases and repeated terminal action rejects. |
| direct-and-group-conversations-01 | Reopen the accepted A/D DM from both sides and assert identical IDs. |
| direct-and-group-conversations-02 | Send in the accepted DM and verify the recipient sees the sender, peer and last-message preview. |
| direct-and-group-conversations-03 | Mark a peer message read twice and verify one readBy entry. Disable read receipts, mark another message and verify no new receipt. |
| direct-and-group-conversations-04 | Open self notes and send; create/reopen group with exact members; rename and assert membership/name. |
| direct-and-group-conversations-05 | Expand a source DM to two Needls with none/all; verify added membership, the member-added activity line, zero/copied source history and unchanged source. |

### Handoffs — H; source tests/sanity/src/handoff-scenarios.js and B/features/handoffs

| ID | Title, actions and expected result |
|---|---|
| handoffs-01 | Create draft patient+attachment, edit summary, read; draft and attachment filename survive. |
| handoffs-02 | Empty draft submit gives 400; delete disposable draft; subsequent detail gives 404. |
| handoffs-03 | Submit populated draft; verify received list/space history, notification and submitted event; recipient edit/withdraw give 403. |
| handoffs-04 | B acknowledges with note; verify status/time/note, sender notification and event; duplicate acknowledgement rejects. |
| handoffs-05 | B adds note then reassigns to C; DB history has one entry and resets acknowledgement; C can acknowledge. |

### Media/notifications/realtime/search/support/runtime — M/N/U as appropriate

Sources: tests/sanity/src/media-scenarios.js, notification-scenarios.js, realtime-availability-scenarios.js, search-scenarios.js, support-scenarios.js, live-runner.js; corresponding B feature controllers/services/socket and app.js.

| ID | Title, actions and expected result |
|---|---|
| media-01 | Upload PNG, download exact bytes, delete, subsequent retrieval 404. |
| media-02 | Upload PDF, compare downloaded bytes; create handoff attachment and reread filename/MIME. |
| media-03 | Send inert image/ECG/document URL metadata; GET same URL/filename; final document sidebar label matches. No provider retrieval proof. |
| notifications-01 | Send ordinary message to non-viewing B; poll inbox/count, reference metadata and personal socket event. |
| notifications-02 | Mention B then emergency message; persisted type/priority match mention/emergency. |
| notifications-03 | Mark one read/unread, channel read, all read, delete; lists/counts match changes. |
| realtime-and-availability-01 | Authenticate two sockets, join, REST send, receive; disconnect/reconnect/rejoin. No second-message assertion exists in this retained case. |
| realtime-and-availability-02 | Start/stop typing; peer receives channel/user IDs. |
| realtime-and-availability-03 | REST/socket availability, room sync, final disconnect; assert stored state, broadcasts and offline presence. |
| search-01 | Known-user name query and phone lookup return intended colleague. |
| search-02 | Global marker search finds message/doctor/channel/attachment/handoff; nonmatching marker returns empty arrays. |
| support-01 | Submit bug, inspect ticket ID/author/type/title/description; missing title fails. |
| startup-01 | GET health; connected test DB and disabled Firebase/Cloudinary reported. |

## New cases

Columns: ID; title/function and ordered actions; expected behavior including persistence/realtime; tier/priority; coverage and clarification. Defaults: NEW, no clarification. Source aliases B/F are expanded in the master plan. Module ownership is the section heading; journeys have a separate accounting category.

### 1. Authentication/session

Preconditions U, unregistered phone per subcheck; dependency local SMS/widget fake and controllable OTP expiry. Sources B/features/auth/auth.controller.js, otp.model.js; B/services/otp.service.js, msg91Widget.service.js; B/middleware/validate.js; F/features/auth/data/repositories/auth_repository.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-AUTH-01 | OTP format boundaries: missing phone, no plus, 6/7/15/16 digits; code missing, 5/6/7 digits and letters | Validator accepts supported E164/6-digit shapes; invalid requests 400 and no user/session | B/P1 | NEW |
| FR-AUTH-02 | Resend before consumption; verify old code then latest | Old invalidated; latest usable; one identity | B/P0 | NEW |
| FR-AUTH-03 | Seed expiry just before/after controlled now; verify correct code; resend after expiry | Expired rejected independently of TTL deletion; fresh code works | B/P0 | NEW |
| FR-AUTH-04 | Two wrong attempts then correct third; separate OTP three wrong then correct fourth; resend | Third valid attempt succeeds; exhausted OTP fails; resend resets usable attempts | B/P1 | partial: authentication-and-profiles-03 |
| FR-AUTH-05 | Fake SMS provider timeout/rejection then success; request again and verify | 503 for transport failure; no authenticated user from failed send; subsequent request usable; record superseded OTP state | B/P1 | NEW |
| FR-AUTH-06 | Fake opaque widget accepted token with verified phone, rejected token, phone mismatch and explicit provider failure response | Valid identity/tokens only for verified matching phone; failure returns error without creating wrong user | B/P0 | partial: authentication-and-profiles-07 |
| FR-AUTH-07 | Expired refresh then newly logged-in refresh; access protected me | Expired refresh rejects; new login restores functional session | B/P0 | partial: authentication-and-profiles-06 |

### 2. Profiles/preferences

U; dependency authenticated unonboarded A for first case. Sources B/features/users/user.controller.js/updateMe,getMe; user.model.js; B/middleware/validate.js; F/features/profile/presentation/widgets/profile_details_form.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-PRO-01 | Save name+role for new user, read me, access spaces, relogin | Onboarding persists and protected app routes become available; same ID and assigned Vocle username | B/P0 | partial: authentication-and-profiles-05 |
| FR-PRO-02 | Update name at 2/100/101, bio 300/301, institution 200/201, pgYear 1/6/0/7, invalid role | Supported endpoints accept exact limits, reject out-of-range with unchanged profile | B/P1 | NEW |
| FR-PRO-03 | Set mentions=false; separately set handoffs=false; GET and relogin | Partial preference updates retain both values and other defaults | B/P1 | NEW |
| FR-PRO-04 | Change title/speciality/avatar/bio; set username, reject a duplicate, remove avatar; reload peer views | Fresh projections reflect edits and avatar removal; normalized username is unique and reserved handles are unavailable | B/P1 | NEW |
| FR-PRO-05 | Edit profile widget, cancel once; submit once with API error then success | Cancel no request; error retains inputs; successful reload renders saved profile | F/P1 | NEW |

### 3. Discovery/lookup

U plus pair acceptance and shared-space relationships independently prepared. Sources B/utils/knownUsers.js; B/features/users/user.controller.js/searchUsers,lookupByPhone; F/features/messages/data/models/user_lookup_result.dart; start_dm_page.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-DISC-01 | Lookup self, shared-space colleague, strangers and accepted peer by phone and relationship API | Both routes agree. Active doctors can receive requests by default; accepted peers can open a DM and strangers require consent | B/P0 | partial: search-01 |
| FR-DISC-02 | Lookup absent/malformed/normalized phones; match a synthetic address book with duplicates and inactive entries | Lookup validates and normalizes; contact match dedupes, returns eligible profiles without raw profile phone fields, accepts up to 3000 entries and leaves inputs unpersisted | B/P1 | NEW |
| FR-DISC-03 | Search name/username/speciality/institution; test short, mixed-case and literal queries, full/partial numbers and space filtering | Known doctors rank first; full phone can find a stranger; partial digits find known doctors; profile phone stays private; space filters apply | B/P1 | NEW |
| FR-DISC-04 | Search with 26 eligible users plus inactive/unonboarded fixtures | At most 25 eligible unique results; inactive and incomplete users are omitted | B/P2 | NEW |

### 4. Spaces/invitations/membership

U/S2; admin role may be model-seeded because no promotion endpoint. Sources B/features/spaces/space.controller.js, space.model.js, space.routes.js; F/features/spaces/presentation/pages/join_invite_page.dart; B/socket/spaceRooms.js.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-SPC-01 | Create name 2/100/101, description 300/301, invalid type; read valid detail | Valid values/defaults persisted; invalid creates leave no partial space/channels | B/P1 | NEW |
| FR-SPC-02 | Preview/join lowercase invite; rotate; repeat preview for member | Case normalization works; alreadyMember true after join; new code usable | B/P1 | partial: spaces-and-invitations-02,-04 |
| FR-SPC-03 | Require approval, request the same join twice, then approve it as admin | One pending request and no membership before approval. The admin can list and approve it. Approval clears the request and grants access to the default channels. | B/P1 | Q14 |
| FR-SPC-04 | Owner/admin update settings; member tries rename/remove/add; admin adds opted-in doctor | Privileges enforced; privacy blocks unsolicited adds by strangers; successful add persists once, exposes history, adds activity and alerts the doctor | B/P1 | NEW |
| FR-SPC-05 | Set availability for members in distinct priority ranks; GET members | on_call before in_ot/on_rounds/in_icu before available before DND before off_duty; ties not specified | B/P2 | NEW |
| FR-SPC-06 | B leaves/removal while online; reload spaces/search, sync rooms, reconnect | Leave and removal immediately revoke space room access. Lists, search and subsequent room sync reflect the current membership. | B/P0 | Q10 |

### 5. Channels

C; dependency owner A and member B. Sources B/features/channels/channel.controller.js/createChannel,getSpaceChannels,updateChannel,archiveChannel; B/utils/channelAccess.js; B/features/messages/message.controller.js/sendMessage.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-CH-01 | Create channel name 1/80/81 and uppercase/space, description 200/201; GET list | Limits/format enforced; accepted entry appears once and exact fields persist | B/P1 | partial: channels-01 |
| FR-CH-02 | Read S/detail/channel lists as A and B with public X/private Y | Public X in both; private Y in creator lists only; compare IDs across three list surfaces | B/P1 | partial: channels-02 |
| FR-CH-03 | Set onlyAdminsCanPost; B sends then A sends; clear setting and B sends | B rejected while enabled, A stored; B succeeds after reset; no rejected message/preview mutation | B/P1 | NEW |
| FR-CH-04 | Update custom description/name; reload; try rename/archive each default | Custom persisted; general/emergency/academics keep names and cannot archive | B/P1 | partial: channels-01,-03 |
| FR-CH-05 | Archive X containing root/pin; reload lists/search then try send | Active surfaces omit X, send rejected, DB messages retained; pin data not silently destroyed | B/P1 | partial: channels-03 |

### 6. Message requests/consent

U; D opt-in, E opt-out; fresh pair per terminal transition. Sources B/features/message-requests/messageRequest.controller.js and routes/model; B/utils/knownUsers.js; F/features/messages/presentation/widgets/message_request_prompt.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-REQ-01 | A requests D with default settings; D requests A before accepting; read both views | Same pending ID, incoming action accept_incoming; one record/count; relationship reports correct direction; pending requests do not open DMs | B/P0 | partial: message-requests-01 |
| FR-REQ-02 | Try self, missing target, already accepted peer and blocked pair | Specific rejection; block denies relationship request eligibility; no pending request/count/notification increase | B/P1 | NEW |
| FR-REQ-03 | Intro lengths 0/280/281; list sent/received/all, pending/accepted/declined | An empty intro receives the exact sender-profile fallback, custom text up to 280 characters is preserved, and 281 is rejected. Persisted and listed intros, peers, directions and status filters agree. Pending counts exclude outgoing requests. | B/P1 | NEW |
| FR-REQ-04 | Recipient accepts/declines; repeat accept and opposite terminal action | Only first valid transition; persisted terminal state and count remain stable | B/P0 | partial: message-requests-02,-03 |
| FR-REQ-05 | Interrupt accept after request state write via DB fault; reload request and DM; retry | An interrupted accept can leave a request accepted without a DM. Retrying restores exactly one DM visible to both participants. | B/P0 | Q7 |
| FR-REQ-06 | Flutter lookup yields sent/received/accepted states; tap supported CTA; inject request error | Correct send/wait/accept/open state; errors preserve retry UI; acceptance navigates returned channel | F/P1 | NEW |

### 7. Direct/group conversations

C plus F–K users eligible via shared S. Sources B/features/channels/channel.controller.js/createOrGetDM,createGroupDM,expandDM,enrichDM; channel.model.js; F/features/messages/presentation/widgets/needl_manage_sheets.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-DM-01 | Create/reopen group through both aliases; exercise legacy one-to-one DM and attempt to add a pending stranger | Exact membership reuses group ID; legacy pair keeps history and gains membership key; pending alone cannot add a stranger; explicit opt-in can | B/P0 | partial: direct-and-group-conversations-04 |
| FR-DM-02 | Create with 8 then 9 distinct other users | 9 total accepted, 10 total rejected with no partial group | B/P1 | NEW |
| FR-DM-03 | Rename to whitespace, 80 and 81 chars; GET from both members | Empty returns fallback display name, stored custom name trimmed/truncated to 80; members unchanged | B/P1 | partial: direct-and-group-conversations-04 |
| FR-DM-04 | Send in two DMs in known sequence; GET list as each user | Most recent lastMessage first; peer is opposite user; self notes isSelfNotes=true and group isNeedl=true | B/P1 | partial: direct-and-group-conversations-02 |
| FR-DM-05 | Expand today with messages before/at/after the supplied phone-local midnight | Copy at and after the cutoff with original timestamps; append one member-added activity line; source untouched | B/P1 | Q2 |
| FR-DM-06 | Expand all with 501 roots plus legacy soft-deleted record; inspect destination IDs/preview | Copy all records to new IDs, including legacy placeholder; preview points to newly appended activity | B/P1 | Q2 |
| FR-DM-07 | Expand with root+thread+quote; open copied thread and quote target | Source graph unchanged; destination thread and quote IDs remapped; append one member-added activity line | B/P0 | Q2 |
| FR-DM-08 | Expand to membership already existing; repeat and compare counts | Existing destination reused without reimporting history or duplicating the activity line; source records retained | B/P1 | NEW |
| FR-DM-09 | Concurrent pair/group reopen requests; inspect exact-membership records | Concurrent attempts return one conversation for each exact pair or group membership. | B/P0 | Q7 |

### 8. Root messaging

C; sources B/features/messages/message.controller.js/model/routes; B/middleware/validate.js; F/features/messages/data/models/message_model.dart and message_repository.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-MSG-01 | Send missing/nonstring/whitespace text, 4000/4001 trimmed chars; valid Unicode/newlines | Invalid 400 no message; supported text persists without unexpected content loss | B/P1 | partial: messaging-and-needl-07 |
| FR-MSG-02 | Page roots with 0/1/100/101 limit, malformed before, empty and exact full final page | Invalid bounds rejected; hasMore uses extra row; no duplicate roots or thread leakage | B/P1 | partial: messaging-and-needl-02 |
| FR-MSG-03 | Quote text >120 chars and image/document; read snapshot after reload | Correct source ID/sender/type and 120-char text or Photo/filename fallback | B/P1 | partial: messaging-and-needl-03 |
| FR-MSG-04 | Edit text twice; attempt image edit; reload and observe event | Text isEdited/editedAt/content persisted; nontext edit 400; event identifies changed message | B/P1 | partial: messaging-and-needl-05 |
| FR-MSG-05 | Edit/delete newest message; delete for self and clear chat; reload preview, quote, search, timeline and thread for both viewers | Edit preserves the quote snapshot; permanent delete updates it and the channel preview. Personal actions only change the caller's visible history, previews and search; new messages still arrive | B/P0 | Q1 |
| FR-MSG-06 | Delete older messages as sender and space admin; exercise legacy DELETE, deny other sender and observe personal-room events | Permanent deletion removes rows, replies, related alerts and pins; unrelated messages and pins remain; clients receive correlated events | B/P1 | partial: messaging-and-needl-05 |
| FR-MSG-07 | Send urgent in general and normal in emergency; reload message/notification | General preserves urgent; emergency overrides to emergency; notification priority follows | B/P0 | partial: messaging-and-needl-07 |
| FR-MSG-08 | Observe an unkeyed send after a lost response, then race and replay a keyed send | Reopening finds the single unkeyed commit. Keyed retries return one message ID and one stored row, update the preview and deliver one personal-room event and push. Reusing the key with another sender or chat creates independent rows. | B/P0 | Q7 |

### 9. Threads/Needl

C with multiple roots/replies. Sources B/features/messages/message.controller.js/getThread,replyToThread,sendMessage; B/features/users/user.controller.js/getNeedl; F/features/messages/presentation/cubit/thread_cubit.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-THR-01 | A/B reply to one root; attempt replies to activity and nested replies; reload root/thread/Needl | Activity and nested replies rejected. Count equals persisted replies, lastReply correct sender/100-char preview, reply IDs stay out of root timeline | B/P0 | partial: messaging-and-needl-04 |
| FR-THR-02 | Three replies, limit=2 then before oldest returned; include deleted reply | Ascending presentation within page; no overlap, correct hasMore; deleted omitted | B/P1 | NEW |
| FR-THR-03 | Seed 41 active roots with distinct updatedAt; GET Needl, archive one channel | At most 40 newest qualifying roots; metadata channel/root IDs correct; archived excluded | B/P1 | NEW |
| FR-THR-04 | Edit and permanently delete the only reply; reload root/thread and Needl | Edited reply is shown; deletion removes reply row, resets aggregate and removes the empty thread from Needl | B/P1 | Q1 |
| FR-THR-05 | Deliver same reply socket twice and then HTTP page in Flutter thread/root views | One rendered reply and one increment; refresh converges to server counts | F/P0 | NEW |

### 10. Reactions/pins/read receipts

C with six distinct live messages. Sources B/features/messages/message.model.js/toggleReaction; message.controller.js/markAsRead; B/features/channels/channel.controller.js/pinMessage,unpinMessage; F/features/messages/presentation/widgets/read_receipt_footer.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-SOC-01 | A and B toggle same emoji; A removes; B adds another; reread/events | Several emojis per user (beta 11-26); adding keeps B's prior emoji; the same emoji again removes it; removal leaves other users intact; event matches stored set | B/P1 | partial: messaging-and-needl-06 |
| FR-SOC-02 | Submit invalid/empty emoji, then react to a permanently deleted message | Invalid emoji leaves existing reactions unchanged; deleted target returns 404 and remains absent | B/P1 | NEW |
| FR-SOC-03 | Pin five distinct; sixth rejected; unpin one then pin sixth; reload detail | At most five, populated message/sender and pinnedBy/time retained, freed slot reusable | B/P1 | partial: messaging-and-needl-06 |
| FR-SOC-04 | Re-pin same ID below cap and at cap; unpin absent ID | Re-pin below cap returns 409; at cap returns 400 (cap checked first); absent unpin succeeds; cardinality unchanged | B/P2 | NEW |
| FR-SOC-05 | B/C mark separate group-DM messages/read batches twice; opt out B for new record | One readBy per user/message, timestamps stable on duplicate, C independent; opt-out no added B receipt | B/P1 | partial: direct-and-group-conversations-03 |
| FR-SOC-06 | Render pending/failed/sent/read messages and preference-disabled footer | UI labels reflect model; no claim sent=delivered; opt-out hides receipt UI | F/P1 | NEW |

### 11. Handoffs/patients

H; sources B/features/handoffs/handoff.controller.js/model/routes; F/features/handoffs/data/models/handoff_model.dart; presentation/cubit/handoff_form_cubit.dart and pages/handoff_detail_page.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-HOF-01 | Draft two patients; replace/edit/remove one with explicit IDs; change date/shift and reload | Remaining patient fields/tasks/flags/attachments exact, draft status and sender preserved | B/P0 | partial: handoffs-01 |
| FR-HOF-02 | Missing bed/alias, bed 20/21, alias 100/101, notes 2000/2001, summary 2000/2001, invalid status/date/shift | Valid schema boundaries save; invalid reject without replacing previous draft | B/P1 | NEW |
| FR-HOF-03 | Submit same populated draft concurrently twice, then acknowledge concurrently twice | One successful transition each, timestamps set once; exactly one transition notification/event by resource after quiescence | B/P0 | partial: handoffs-03,-04 |
| FR-HOF-04 | Check invalid draft transitions and recipient edits; creator edits an acknowledged handoff then withdraws it | Edit is audited, preserves patients, triggers re-acknowledgement and sends an alert; withdrawal retains audit data, hides views and alerts without an open link | B/P0 | partial: handoffs-02,-03 |
| FR-HOF-05 | Read draft through received status filter/detail/space/search as B/member/admin | Only the author can retrieve a draft. The recipient, another member and an admin who is not the author cannot discover or read it through list, detail, history or search. | B/P0 | Q3 |
| FR-HOF-06 | List sent/received/all by status, S/S2 and date with records at day boundaries | Correct participant/date filters; populated users; draft visibility handled under Q3 | B/P1 | NEW |
| FR-HOF-07 | Page space history with out-of-order IDs vs shiftDate; limit=2 | Pages follow shift date and ID order, with every fixture ID returned exactly once. | B/P1 | Q4 |
| FR-HOF-08 | Add each note kind after submit, empty/1000/1001 text; reread | Valid trimmed text/author/kind/time append, blank/oversize rejected; handoff patient/status unchanged | B/P1 | partial: handoffs-05 |
| FR-HOF-09 | Reassign acknowledged B→C then C→B; inspect histories/inboxes/events | Two ordered history entries, new assignee/submitted, ack reset, patients retained, correct new notification | B/P0 | partial: handoffs-05 |
| FR-HOF-10 | Reassign same assignee, nonmember, and draft; note at route limit | Rejected invalid transition, history/ack unchanged; supported note limit follows route and model | B/P1 | NEW |
| FR-HOF-11 | Flutter draft save succeeds then submit fails; retry submit | Existing draft ID reused; input retained, no duplicate draft; submit only after save success | F/P0 | NEW |
| FR-HOF-12 | Render yesterday/today/tomorrow submitted and acknowledged handoffs around local midnight | Lifecycle labels follow the phone's local day boundary and the backend status stays unchanged. | F/P1 | Q12 |
| FR-HOF-13 | Patient editor adds/removes tasks and attachment, flags patient, cancel then save | Cancel leaves form unchanged; save updates selected patient only; validation shown before submit | F/P1 | NEW |

### 12. Media

M+C/H as needed; sources B/features/media/media.routes.js/controller; B/constants/index.js/MEDIA; B/utils/localMediaStorage.js; F/features/media/data/services/media_picker_service.dart, document_open_service.dart; F/features/profile/presentation/pages/avatar_crop_page.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-MED-01 | Upload missing file, supported PNG/PDF/MP4, unsupported TXT/DOC, 25MiB/25MiB+1 file | Missing/unsupported/oversize reject; supported bytes/metadata retained; exact limit from MEDIA.MAX_FILE_SIZE_BYTES | B/P1 | partial: media-01,-02 |
| FR-MED-02 | Upload octet-stream named .pdf/.mp4 then inspect returned metadata/open | With generic MIME, the filename extension selects PDF or video. Local metadata remains consistent and downloaded bytes match the uploaded bytes. | B/P1 | Q5 |
| FR-MED-03 | Upload local PNG, send and independently fetch it, then delete for everyone | Stored message refers to downloadable local bytes; permanent deletion makes the attached file unavailable | B/P0 | Q5 |
| FR-MED-04 | Upload and send video and synthetic audio; try invalid audio metadata | Video and voice note persist; receiver can fetch voice bytes and metadata; missing file, invalid duration or waveform are rejected | B/P1 | Q5 |
| FR-MED-05 | Fake provider image/PDF/video upload responses and failure; inspect requests/output | image/raw/video resource type, folders, filename/size, thumbnail/delivery mapping; provider error returns upload failure, no message created | B/P1 | NEW |
| FR-MED-06 | Upload and save avatar A, replace it with B, then reload the profile | The profile points to B, B's exact bytes remain downloadable, and A becomes unavailable automatically. | B/P1 | Q6 |
| FR-MED-07 | Delete referenced file and handoff-context/video file; reopen consuming view | Deleted image, video and handoff files become unavailable. Handoff attachment entries lose their URLs and return the matching deleted labels. | B/P1 | Q6 |
| FR-MED-08 | Device pick/cancel image/PDF/video, deny permission then allow; open file via OS | Cancel sends nothing; denial recoverable; supported selected file preview and external opener work; unsupported formats clearly fail | D/P1 | NEW; Q5 only for unsupported pipeline |

### 13. Notification inbox

N; sources B/features/notifications/notification.controller.js/model; B/services/notification.service.js/notifyNewMessage,notifyMention; B/socket/channelViewers.js; F/features/notifications/presentation/cubit/notifications_cubit.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-NOT-01 | B joins viewed channel; A sends ordinary then emergency; B leaves and A sends ordinary | Ordinary not stored in Alerts while viewing (the phone push is still sent — beta 11-26, lost-data case); emergency still stored; later ordinary stored; sender excluded | B/P0 | partial: notifications-01,-02 |
| FR-NOT-02 | Mention B and self while B viewing/not viewing; inspect records | Self mention excluded; viewed B mention suppressed; non-viewed B gets mention; ordinary and mention may both exist by type | B/P1 | partial: notifications-02 |
| FR-NOT-03 | Seed read/unread types across 3 pages; query unreadOnly/type/limit/before | Filtered pages no overlap, correct hasMore; returned unreadCount is total user unread, not filtered page length | B/P1 | partial: notifications-03 |
| FR-NOT-04 | Channel read with string/ObjectId metadata, unrelated channel, then repeat | Both representations read, unrelated unchanged, repeat modifiedCount=0; count reconciles | B/P1 | partial: notifications-03 |
| FR-NOT-05 | Inject notification DB failure after successful send, restore; read message and perform new send | First message persists despite side-effect failure; next send notification works; no automatic replay promise | B/P1 | NEW |
| FR-NOT-06 | Socket notification then HTTP refresh, toggle unread/read and open a grouped chat in Flutter | Dedupe by ID; badge/list agree; grouped read clears the chat once and preserves another chat; mutation failure preserves retryable state | F/P0 | NEW |

### 14. Push/device-token lifecycle

N; fake messaging transport only. Sources B/features/users/user.model.js/addFcmToken; B/features/auth/auth.controller.js/logout; B/services/notification.service.js; F/core/notifications/fcm_service.dart, grouped_message_notification.dart, notification_reply_sender.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-PUSH-01 | Register t1–t6, re-register t3, logout t3 | Most recent five unique tokens retained; t3 moved to front then removed; other device tokens stay | B/P1 | partial: authentication-and-profiles-07 |
| FR-PUSH-02 | Disable each mapped preference; emit matching notification with fake push capture | Inbox/socket still persist; disabled type sends no push; enabled control does send | B/P1 | NEW |
| FR-PUSH-03 | Controlled time at start/end for same-day/overnight/equal quiet hours, emergency preference on/off | Quiet hours use server time with inclusive start and exclusive end. Equal times disable quiet hours. Emergency delivery bypasses the quiet-hour window after the preference check. | B/P1 | Q9 |
| FR-PUSH-04 | Fake stale-token error for t1, temporary error t2, success t3 | t1 eventually removed; t2/t3 retained; persisted inbox unaffected; string metadata and routing fields correct | B/P1 | NEW |
| FR-PUSH-05 | Device injected background notification for same channel twice and other channel; tap/reply | Correct channel grouping, navigation and local reply dispatch; successful reply stored once in local backend; no real FCM proof | D/P0 | NEW |
| FR-PUSH-06 | Device deny notifications then grant; token refresh and logout/relogin | App remains usable; refreshed token registration and logout removal verified locally; no platform delivery guarantee | D/P1 | NEW |

### 15. Realtime/presence

C/N; sources B/socket/index.js, spaceRooms.js, handlers; F/core/socket/socket_client.dart; F/core/realtime/typing_presence.dart; F/core/presence/presence_cubit.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-RT-01 | Connect two devices as A, disconnect first, then last; observe B and DB | First disconnect leaves online; last emits offline and lastSeenAt persists | B/P0 | partial: realtime-and-availability-03 |
| FR-RT-02 | A joins new S while connected; sync/reconnect; receive space event | New space room included, sync acknowledgement count correct; presence snapshot IDs unique | B/P1 | partial: realtime-and-availability-01,-03 |
| FR-RT-03 | Update availability via REST then socket with note/until; read me and peer payload | REST and socket availability updates persist and the peer receives matching status, note and until fields. | B/P1 | Q8 |
| FR-RT-04 | Two clients type/stop; duplicate events; leave/dispose Flutter chat; advance clock | Correct peer/channel typing state; no self indicator; timeout clears stale typing; disposed listeners do not update closed state | F/P1 | partial: realtime-and-availability-02 |
| FR-RT-05 | Disconnect B; A sends/edits; reconnect/rejoin and fetch | HTTP recovers persisted state for fresh connection; limited Socket.IO recovery is tested separately; Flutter duplicate events do not duplicate messages | F/P0 | partial: realtime-and-availability-01 |
| FR-RT-06 | Expire stored access token, resume and reconnect; refresh success then failure | Valid refresh reconnects with new token; failure yields session recovery UI without endless connection loop | F/P0 | NEW |
| FR-RT-07 | Preserve Socket.IO session/offset, interrupt transport briefly within configured 120 seconds, send while disconnected, reconnect; then type/join/update availability | Configured recovery restores missed events/rooms; recovered connection must still have functional handlers and presence; compare fresh reconnect control. Source skips handler registration when recovered, so flag any runtime failure rather than assuming listeners survive | B/P0 | NEW |

### 16. Global search

C/H with unique markers and fixed timestamps; sources B/features/search/search.controller.js/globalSearch; F/features/search/presentation/pages/global_search_page.dart and data/repositories/search_repository.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-SRCH-01 | Query each type and all, mixed case/whitespace/literal punctuation, q length 1/2 | Correct populated arrays only, query trimmed; q<2 rejected; literal matching | B/P1 | partial: search-02 |
| FR-SRCH-02 | 51 matching messages/attachments; limit=1/50; archive one channel | Max 50 per category, newest first where sorted; archived results omitted | B/P1 | NEW |
| FR-SRCH-03 | Search alias/ward/bed/diagnosis/notes vs summary in handoff | The author sees a patient-specific title for a patient match and the summary for a summary match. The selected handoff opens by its exact ID. Draft privacy under Q3 is covered by FR-HOF-05. | B/P1 | partial: search-02 |
| FR-SRCH-04 | Flutter type query A then B; return B response before A; empty/error then retry | Latest visible query owns results, no stale overwrite; error state recoverable; correct result route selected | F/P1 | NEW |

### 17. Support/developer tools

U/F0; sources B/features/support/support.controller.js/routes; B/features/dev/dev.routes.js; F/features/support/presentation/pages and features/dev/presentation/pages/developer_mode_page.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-SUP-01 | Submit feature and feedback; DB inspect each; blank title/description | Correct distinct type/author/open status; required blanks rejected | B/P2 | partial: support-01 |
| FR-SUP-02 | Bug/feature lengths title 201, description 5001, steps/context 3001 | Controller trims/truncates to 200/5000/3000; accepted ticket data exact | B/P2 | NEW |
| FR-SUP-03 | Dev enabled: seed notification/conversation/handoff; no-space then joined user | No-space gives actionable error; joined fixtures created with correct IDs/content; disabled mode rejects seed | B/P2 | NEW |
| FR-SUP-04 | Flutter bug/feature/feedback error then success; open help/legal/contact | Input retained on error, success acknowledgement matches ticket; routes and bundled content render; external contact intent captured only | F/P2 | NEW |

### 18. Startup/navigation/lifecycle

F0/D0; sources F/features/auth/presentation/bloc/auth_bloc.dart; F/core/router/app_router.dart, shell_tab_history.dart, app_navigation_back_handler.dart; F/core/lifecycle/app_lifecycle_handler.dart; F/core/network/auth_interceptor.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-NAV-01 | Launch no session, valid incomplete session, valid onboarded session | Login/profile setup/home respectively, no transient wrong destination; stored identity loaded | F/P0 | partial: widget_test.dart splash only |
| FR-NAV-02 | HTTP 401 refresh success, failure, repeated 401 and concurrent requests | Concurrent expired requests share renewal and retry with the new token. Denied renewal clears the session and signals expiry. A timeout keeps the session, and an anonymous 401 starts no renewal. | F/P0 | Q7 |
| FR-NAV-03 | Open a chat from Messages and press system Back twice | First Back returns one level to Messages; second Back returns to Home (beta 11-14 issue 3) | F/P1 | NEW |
| FR-NAV-04 | Device background, offline, foreground, restore network | Resume invokes connection restoration; current chat can refetch; input survives supported draft storage | D/P0 | NEW |
| FR-NAV-05 | Device force-stop/relaunch with session then logout and relaunch | Secure session restoration routes correctly; logout removes local session even if API logout errors | D/P0 | NEW |

### 19. Composer/offline state

F0; sources F/features/messages/presentation/cubit/channel_chat_cubit.dart/thread_cubit.dart; F/core/storage/draft_message_service.dart; F/core/chat/chat_transcript_cache.dart; F/features/messages/presentation/pages/channel_chat_page.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-OFF-01 | Send text; deliver matching socket before HTTP and then reverse order | Optimistic row reconciled to one server ID, isSending cleared; text/quote retained | F/P0 | NEW |
| FR-OFF-02 | Send transport error; reopen chat; successful subsequent send | Failed row visibly failed, composer usable; no invented durable queue or automatic resend | F/P0 | NEW |
| FR-OFF-03 | Save root/thread drafts separately; recreate service; clear one; list draft channels | Exact text restored; thread keys separate/excluded from channel badges; unrelated draft retained | F/P1 | partial: draft_message_service_test.dart |
| FR-OFF-04 | Cached transcript then offline load, reconnect fetch changed content | Cache offers prior messages in process; recovery replaces stale state; app restart does not promise disk transcript | F/P1 | NEW |
| FR-OFF-05 | Start attachment upload, fail then retry/cancel; double-tap send while busy | No text-message success before upload/send success; error visible, no duplicate busy submission | F/P1 | NEW |
| FR-OFF-06 | Logout A, login B on same storage, inspect drafts/bookmarks/recent/cache | Decide retained/account-scoped data Q11; capture leak/stale UX without presuming implemented cleanup | F/P0 | Q11 |

### 20. Saved/recent items

F0; sources F/core/storage/bookmark_service.dart, recent_items_service.dart; F/features/bookmarks/presentation/pages/bookmarks_page.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-SAVE-01 | Save message/thread/handoff bookmarks, re-save same ID, restart service, toggle off | One item per ID, newest savedAt first, routes carry correct IDs; remove persists | F/P1 | NEW |
| FR-SAVE-02 | Corrupt bookmark JSON and missing target on navigation | Corrupt data returns empty safely; unavailable target shows recoverable error, not crash | F/P2 | NEW |
| FR-SAVE-03 | Visit 9 channels and pin 13 items; revisit/re-pin duplicate; recreate service | Recent channels cap 8, pins cap 12; dedup/order preserved; independent recent-space behavior not assumed capped | F/P2 | NEW |

### 21. Home/dashboard

F0 with fake assigned handoffs and two spaces; sources F/features/home/data/dashboard_preferences_service.dart; presentation/cubit/home_dashboard_cubit.dart; widgets/doctor_workspace_widgets.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-HOME-01 | Hide/reorder widgets, save/recreate, reset; older/corrupt stored config | Order/visibility survive, defaults restored, missing new widgets merged; corruption safe defaults | F/P1 | partial: dashboard_preferences_service_test.dart |
| FR-HOME-02 | Submitted assigned handoff, acknowledge/reassign through fake refreshed responses | Assigned/shift/task cards reflect current assignee/status; no separate roster state fabricated | F/P0 | NEW |
| FR-HOME-03 | Empty dashboard then mixed hospital/department announcements/emergency channels; partial API failure | Appropriate empty/action cards, correct target navigation; DM-load failure falls back to empty DMs; required repository failure sets dashboard error and retry restores data | F/P1 | NEW |

### 22. Forwarding/invites/deep links

F0/D0+C; sources F/features/messages/presentation/widgets/forward_message_sheet.dart; F/features/spaces/presentation/pages/join_invite_page.dart, scan_invite_qr_page.dart; F/core/utils/qr_decode_utils.dart; F/core/notifications/push_notification_router.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-LINK-01 | Forward text and media to chosen existing chat; fake failure then retry | The widget submits exact source and destination IDs for the server copy, uses one idempotency key across retry, keeps the sheet after failure and closes it on success. No request pastes a link or storage URL as message text. Backend copy behavior is covered by the v36 API verifier. | F/P1 | NEW |
| FR-LINK-02 | Copy the exact message link, open it while signed out, then authenticate and open it again | The real router goes to sign-in first, resumes the copied link with the exact channel and message IDs, and opens the same target when already signed in. | F/P2 | Q13 |
| FR-LINK-03 | Push channel/DM/handoff/missing target; rapid taps; logged-out then login | Latest debounced route wins; auth queues intended destination; missing target falls back to notification/handoff list | F/P0 | NEW |
| FR-LINK-04 | Device scan invite QR/raw code/link, deny camera, cancel; preview then join | Supported code extracted, no accidental join on cancel, permission recovery; join reflects actual member/pending response | D/P1 | partial: phone_utils_test.dart parsing; Q14 pending UI |

### 23. Runtime/error recovery

U+C; isolated process lifecycle; sources B/app.js/server.js/middleware/errorHandler.js; F/core/network/api_client.dart; F/shared/data/repositories/base_repository.dart.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-RUN-01 | Persist profile/space/message/handoff; restart backend against same disposable DB; reconnect/read | Same IDs/content/status available; ephemeral presence rebuilt from new sockets | B/P0 | NEW |
| FR-RUN-02 | Stop DB during read, restore and request again | Bounded error/no fabricated empty success; recovery permits fresh read; no automatic failed-write replay assumed | B/P1 | NEW |
| FR-RUN-03 | Flutter fake timeout/5xx/malformed response then success across list and detail | Error state distinct from empty result; loading terminates; retry restores correct data | F/P1 | NEW |

### 24. Oct 2026 product bugfixes (manual QA checklist; not yet registered as FR-* IDs)

Tracked outside the 187-case registry until suite coverage lands. Manual/product verification:

- **Needl list isolation:** Needl shows only group DMs (3+ people); 1:1 stay under Messages/DMs
- **Needl multi-create:** Create Needl twice with different members; memberships stay exact and distinct
- **Start a DM contacts:** Suggestions are Vocle colleagues only; phone address book never shown
- **Handoff reassigned:** After B→C reassign, B sees Reassigned (read-only); C Pending; socket reload
- **Alerts Channels filter:** Filter by spaceId; tap opens correct space/channel
- **Profile username:** vocleUsername persists across relaunch; inline validation
- **Join QR themes:** QR/code readable and scannable in light and dark
- **Dark theme:** Applies app-wide and persists across relaunch
- **Floating composer:** Stays above keyboard; last message visible; send/attach tappable
- **Needl add-people search:** Preload colleagues; 1-char debounce; phone lookup; error on failure
- **Read receipts off:** Seen hidden in 1:1 when sender disabled receipts
- **System back:** Nested pops; first root back hints; second exits

## Cross-feature journeys (not extra feature modules)

U+C+H through public APIs for B; D0 uses actual UI and local backend. Dependencies are explicit chain order; failures block later steps, while independent component cases still run. Sources are the participating module anchors above. No model seeding may substitute the operation validated by the journey.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-JRN-01 | Register A/B, onboard, A creates S, B joins, exchange text, A submits H, B acknowledges, relogin and reload | Stable identities/membership/messages/handoff status and notifications across sessions; no invented handoff system message | B/P0 | NEW integrated journey |
| FR-JRN-02 | Lookup opted-in D, send request, D accepts, exchange DM, mark read, reopen from both users | Consent changes ability to message, one DM ID, exact messages/receipt and notification route | B/P0 | partial: request/DM sanity chain |
| FR-JRN-03 | Submit H to B; B cant_cover note; reassign C; C acknowledges; A refreshes inbox/history | Responsibility moves without losing patients/tasks; history/notes/ack reset/new ack and alerts consistent | B/P0 | partial: handoffs-05 |
| FR-JRN-04 | B leaves S, reloads spaces/search/Needl and syncs socket; rejoins current invite | Leaving immediately revokes realtime access and removes membership-scoped lists and search results. Rejoining restores the expected visibility and room membership. | B/P0 | Q10 |
| FR-JRN-05 | Device compose draft, background/offline, resume, send when online, receive peer reply, logout/relogin | Draft and committed content survive their supported storage scope; exactly one displayed committed message after refetch | D/P0 | NEW |
| FR-JRN-06 | Device receive injected handoff notification cold-start; login if needed; open, acknowledge, inspect sender | Right handoff/assignee displayed; one acknowledgement; sender sees local backend update; no real provider proof | D/P0 | NEW |

## Guardrails for implementation

Do not treat question-marked rows as expected failures or accept source bugs as desired contracts. Split verified subassertions from unresolved ones in reports, keeping this stable parent ID. Preserve the 48 existing IDs and existing failure gates. Existing Flutter unit coverage is credited as partial, not as completed widget/device proof. No route count, successful upload alone, or healthy backend proves a mobile workflow.


### 25. Needl group conversations — latest master expansion

Sources: backend channels routes/controller, channelAccess, knownUsers, messaging/socket handlers; Flutter ChannelRepository, ChannelModel, MessagesHubPage, StartDmPage, needl_manage_sheets.dart and ChannelChatPage. Baseline source 4c01dc24247aa95a73e286a2b42c7f2f81257c7a. The older Threads/Needl inbox remains separate; all original IDs and assertions are retained. Prior October manual Needl bullets are addressed here. Fixtures C/F0, synthetic only.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-NDL-01 | Create separate Needls with overlapping member sets | Different exact member sets return distinct IDs; repeating either intent reuses only its own group; DB memberships remain exact | B/P0 | NEW |
| FR-NDL-02 | Reject malformed group creation on both route aliases | Missing, empty, nonarray, malformed or object-shaped user IDs return validation errors without channel creation | B/P0 | NEW |
| FR-NDL-03 | Reject nonexistent participant without partial Needl | 404 and unchanged channels/messages; previously valid participants do not create a partial group | B/P1 | NEW |
| FR-NDL-04 | Respect unrelated colleague request opt-out | 403 and no new group when any selected outsider disallows message requests | B/P1 | NEW |
| FR-NDL-05 | List Needls for every member and exclude outsiders | All members independently retrieve the same ID and exact membership; unrelated doctor never lists it | B/P0 | NEW |
| FR-NDL-06 | Deny outsider detail and members access | Detail and member endpoints deny nonmembers without exposing group data or changing persistence | B/P0 | NEW |
| FR-NDL-07 | Deny outsider rename without changing name | 403; all members and DB retain prior title and membership | B/P1 | NEW |
| FR-NDL-08 | Ignore membership and identity mass assignment on rename | Only name changes; members, type, owner, pair key and space binding remain unchanged | B/P1 | NEW |
| FR-NDL-09 | Project group members without private credential fields | Exact IDs and public profile fields; no phone, OTP, refresh or device credentials returned | B/P1 | NEW |
| FR-NDL-10 | Verify archived Needl read-only behavior and record expansion policy | Archived groups disappear from lists; authorized historical detail is readable and message sends denied; whether expansion is permitted requires NDL-D1 | B/P0 | NEW |
| FR-NDL-11 | Validate expansion payload before writes | Invalid history, IDs, date, offset and empty input rejected; source and destination resources unchanged | B/P1 | NEW |
| FR-NDL-12 | Reject missing or space-channel expansion source | Missing source 404; ordinary space channel 400; no hidden direct conversation created | B/P1 | NEW |
| FR-NDL-13 | Deny outsider expansion of a private Needl | 403 with no source mutation, copied messages or new destination | B/P0 | NEW |
| FR-NDL-14 | Reject additions containing only existing participants | 400 for self or existing-only selection; duplicates do not produce an empty or duplicate expansion | B/P1 | NEW |
| FR-NDL-15 | Reject nonexistent or ineligible new participant atomically | 404/403 before destination or history writes; source membership/content preserved | B/P1 | NEW |
| FR-NDL-16 | Normalize mixed existing and duplicate new participants | Destination contains each old/new person once; source remains separate and unchanged | B/P1 | NEW |
| FR-NDL-17 | Enforce expansion nine-person boundary | Expansion to nine succeeds; tenth rejected without partial group or source membership changes | B/P0 | NEW |
| FR-NDL-18 | Omitted history creates a fresh conversation | No source messages copied when history is omitted; the destination records member-added activity and accepts independent messages | B/P1 | NEW |
| FR-NDL-19 | Copy today using explicit phone-local midnight | Before boundary excluded; exact boundary and later timestamps included unchanged; source rows unchanged | B/P1 | NEW |
| FR-NDL-20 | Handle today with no qualifying messages | Destination contains only member-added activity with its matching preview; source history survives and new messages can be sent | B/P1 | NEW |
| FR-NDL-21 | Copy heterogeneous history and deletion state | Text/media/mentions/priority/sender/timestamps and deleted placeholders copied with new IDs; source untouched | B/P1 | NEW |
| FR-NDL-22 | Deliver Needl messages to all participants | Subscribe before send; each participant receives correlated message ID; DB and independent reads agree | B/P0 | NEW |
| FR-NDL-23 | Keep expanded conversation traffic out of original and outsider audiences | New member receives destination message; notifications belong only to destination participants; source history and outsider inbox unchanged | B/P0 | NEW |
| FR-NDL-24 | Require authentication for all Needl endpoints | Create/list/detail/members/rename/expand/message actions reject anonymous requests without writes | B/P0 | NEW |
| FR-NDL-25 | Edit and delete Needl messages with independent reload | Edited content persists before delete-for-everyone; deleted message is absent from storage and participant history; unrelated group stays intact | B/P0 | NEW |
| FR-NDL-26 | Persist group pins and per-member receipts | Group member pin/unpin and read receipts persist; outsider actions denied; exact referenced message retained | B/P0 | NEW |
| FR-NDL-27 | Restore Needl identity after backend restart | Same group ID, title, members, rename activity and message survive a backend restart against the disposable DB | B/P0 | NEW |
| FR-NDL-28 | Converge concurrent expansion on one destination | Concurrent same-membership expansions return one usable destination with one activity line and complete, nonduplicated history | B/P0 | NEW |
| FR-NDL-29 | Recover history copy after a database write failure | Fault returns bounded error; after fixture fault removed, retry returns complete intended history without duplicates; source unchanged | B/P0 | NEW |
| FR-NDL-30 | Keep group participation distinct from accepted pair consent | Group membership alone cannot create an accepted one-to-one DM; no hidden pair channel appears | B/P0 | NEW |
| FR-NDL-31 | Classify and label Needls consistently | 1:1, self notes and space channels excluded; 3+ members or server group flag included; custom names, stale single-peer names and fallback labels correct | F/P1 | NEW |
| FR-NDL-32 | Create group through real client repository | Exact primary endpoint/body and parsed group identity/members; no fake server correctness claim | F/P1 | NEW |
| FR-NDL-33 | Use legacy creation alias only for not-found | 404 triggers exactly one alias call; validation/forbidden/server failures propagate without fallback mutations | F/P1 | NEW |
| FR-NDL-34 | Serialize all history modes and device midnight | All/today/none payloads preserved; only today includes UTC ISO representing local midnight; returned group parsed | F/P1 | NEW |
| FR-NDL-35 | Parse list detail member and rename contracts | Correct routes/bodies and typed results; malformed data raises a client error, never fabricated empty success | F/P1 | NEW |
| FR-NDL-36 | Separate Needl tab from Direct and space channels | Only group DMs rendered under Needl with correct group identity, member count, draft preview and per-conversation unread badge; 1:1 stays Direct | F/P0 | NEW |
| FR-NDL-37 | Show Needl empty and error states with recovery | Empty create CTA navigates to Start DM; repository failure shows error; refresh success restores correct group | F/P0 | NEW |
| FR-NDL-38 | Preload only distinct Vocle colleague suggestions | Self/empty IDs excluded; repeated colleagues deduplicated; no device address-book dependency | F/P1 | NEW |
| FR-NDL-39 | Debounce name search and discard stale responses | Two-character Start DM query executes after controlled debounce; newer query results survive older response completion | F/P1 | NEW |
| FR-NDL-40 | Distinguish search failure and restore suggestions | Visible error on failure; clearing search restores known colleagues rather than stale failed results | F/P1 | NEW |
| FR-NDL-41 | Create Needl from exact selected colleagues | Two selected colleague IDs submitted once; resulting group route uses returned ID; stale 1:1 response cannot navigate as Needl | F/P0 | NEW |
| FR-NDL-42 | Retain selected colleagues after create failure | Error visible; selected identities retained; retry succeeds; duplicate in-flight taps do not create extra requests | F/P0 | NEW |
| FR-NDL-43 | Create multiple Needls without selection leakage | Fresh creation screen starts unselected; second selection submits a distinct exact set and opens its own returned group | F/P0 | NEW |
| FR-NDL-44 | Preload add-people suggestions safely | Sorted distinct colleagues; exclude self/existing/empty IDs; suggestions render without typing | F/P1 | NEW |
| FR-NDL-45 | Discard stale add-people search responses | Controlled debounce and out-of-order completions keep only latest query results | F/P1 | NEW |
| FR-NDL-46 | Normalize add-people phone lookup and filter forbidden selections | Phone normalized correctly; self and existing members not selectable; eligible lookup result shown | F/P1 | NEW |
| FR-NDL-47 | Expose add-people search failures and recover | Failure shown as error, not empty result; subsequent successful query restores choices | F/P1 | NEW |
| FR-NDL-48 | Maintain selected chips across queries | Selections retained while searching; deleting chip removes exact ID; empty selection disables submit | F/P1 | NEW |
| FR-NDL-49 | Select history options and cancel safely | Default all; today/none map to correct expansion payload; cancel/dispose produces no mutation or dangling timer error | F/P1 | NEW |
| FR-NDL-50 | Recover add-people submission and block double taps | Failed expansion retains sheet/history/selection; pending submission disabled; one successful retry navigates to returned group | F/P0 | NEW |
| FR-NDL-51 | Cancel or save rename with bounded trimmed input | Cancel no API request; max 80 chars enforced; save trimmed name and correct group ID; success acknowledged | F/P1 | NEW |
| FR-NDL-52 | Show rename error without claiming success | Server error visible; no success snackbar or false local title update; original group identity retained | F/P1 | NEW |
| FR-NDL-53 | Display Needl members in stable self-first order | Self first then case-insensitive name order; correct count/roles/presence; original members list not mutated | F/P1 | NEW |
| FR-NDL-54 | Render group chat identity and group-only menu | Needl title not overwritten by first peer; member count and rename/people options shown; sender identity rendered for group message | F/P0 | NEW |
| FR-NDL-55 | Subscribe as the three original Needl members, add a fourth with history, then reload both conversations | Each original member receives the same persisted continuation line and destination ID. Old history remains, the preview points to the line, and the new member can read copied history in the destination only | B/P0 | NEW |

### 26. Platform operations

U; start with synthetic doctors A, B and C and a disposable database. Restart only the test backend with A on the platform allowlist. Use minimal aggregate fixtures, a test feedback ticket and no external media. The module removes its backend, database and runtime after reporting.
Sources: B/features/admin/admin.controller.js and admin.routes.js; B/middleware/auth.js; B/features/support/support.controller.js.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-ADM-01 | Compare ops voice metrics before and after synthetic message and handoff records | Only allowlisted A can read. Active audio and video count once, system and deleted messages are excluded, and only nondraft handoffs with shift audio count as voice handoffs | B/P1 | NEW |
| FR-ADM-02 | Compare ops overview and feedback after adding active and archived conversation fixtures, availability and an open ticket | Active self notes, DM and Needl count in their own buckets. Inactive doctors do not increase on-call counts. Ops can read the exact feedback and the open count increases once | B/P1 | NEW |

### 27. Voice assistant

U; use fake OTP delivery for an onboarded and an incomplete synthetic identity. Leave the Anthropic provider unconfigured. Use synthetic commands and compare the real database before and after. The module removes its backend, database and runtime after reporting.
Sources: B/features/assistant/assistant.controller.js and assistant.routes.js; B/middleware/auth.js.

| ID | Title and actions | Expected result | Tier/priority | Coverage / question |
|---|---|---|---|---|
| FR-AST-01 | Try assistant routes before onboarding, then interpret a synthetic command and the exact length boundary with no provider configured | Authentication and onboarding gates apply. A trimmed 1000-character command gets an empty proposal and 1001 characters fails validation. No message, handoff or availability change persists | B/P0 | NEW |

### Needl Voice and shared messaging

Sources: NeedlVoiceCubit, NeedlVoiceView, VoiceRecorderController, VoiceNotePlayback, message and search controllers, and the voice device journey.

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-VCE-01 | Record peer typing then send and transcribe audio in a consented DM | Recipient sees matching typing, audio arrival, transcript event and durable voice history (`?mode=voice`), downloads original bytes, and the text chat history never contains the clip (beta 11-18: Needl Voice is a separate space). | B/P0 | NEW |
| FR-VCE-02 | Find a Needl transcript after it is written and hide the clip for one member | Search uses the transcript and honors membership and personal deletion. The other Needl member retains the clip and the separate DM never lists it. | B/P0 | NEW |
| FR-VCE-03 | Expire the clip sender token and try unauthorized and invalid transcript edits | Expired, other-user, cross-chat and over-limit attempts preserve pending state. Refresh allows the sender to save and later clear the transcript without losing audio. | B/P0 | NEW |
| FR-VCE-04 | Load the voice view from mixed chat history | Only the existing audio clip is listed. | F/P1 | NEW |
| FR-VCE-05 | Send a recording and attach the on-device transcript to the server ID | Optimistic card is replaced, typing stops, transcript is set and the temp WAV is deleted. | F/P0 | NEW |
| FR-VCE-06 | Send voice when speech recognition returns no text | The recorded clip remains listed and its transcript status becomes unavailable. | F/P1 | NEW |
| FR-VCE-07 | Reject a voice send after the upload | Failed optimistic card is removed, an actionable error is shown and transcription is skipped. | F/P0 | NEW |
| FR-VCE-08 | Receive recording and transcript updates for a voice peer | Voice typing is shown and cleared, text typing ignored and a transcript update is merged into its clip. | F/P1 | NEW |
| FR-VCE-09 | Autoplay two incoming clips, then record and disable autoplay | Clips start in order. Recording and disabled autoplay suppress additional playback while preserving incoming cards. | F/P0 | NEW |
| FR-VCE-10 | Fail a voice upload, then record again | No send, transcription, pending card or temporary file remains after failure. Retry sends one clip and clears the error. | F/P0 | NEW |
| FR-VCE-11 | Pause and resume a clip with another clip queued | The paused position stays intact and the next clip waits for completion. | F/P1 | NEW |
| FR-VCE-12 | Receive a live clip and transcript before old history returns | The initial history and the live clip coexist, with the live transcript preserved. | F/P0 | NEW |
| FR-VCE-13 | Leave the voice view while recording | Playback stops at recording start, closing the cubit clears the signal, and later socket clips cannot play or send. | F/P1 | NEW |
| FR-VCE-14 | Open Needl Voice from the DM header, deny microphone permission, slide to discard, then hold and send | Denied and discarded capture make no upload or message. One granted clip appears in the recipient's voice history, stays outside loaded text history for both doctors, plays in Needl Voice and stops when leaving. | D/P0 | NEW |
| FR-VCE-15 | Receive another clip while voice playback is paused | The paused clip and its position stay active while the new clip waits. | F/P0 | NEW |
| FR-VCE-16 | Fail an audio load with another incoming clip queued | The failed clip remains visible and the next clip loads and plays. | F/P0 | NEW |

### Handoff voice

Sources: HandoffVoiceNoteField, HandoffFormCubit, patient editor, HandoffVoiceNotePlayer and handoff controller voice validation and versioned writes.

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-HOF-14 | Submit a handoff with uploaded shift and patient audio | The draft is private, receiver gets submission and both attachments with exact stored bytes, and editing is restricted to the sender. | B/P0 | NEW |
| FR-HOF-15 | Reject invalid handoff audio, then replace and remove the patient note | Invalid edits leave the version and notes intact. The same patient gets the new note, shift audio stays put, and old bytes remain auditable. | B/P0 | NEW |
| FR-HOF-16 | Race two audio edits on an acknowledged handoff and recover the stale edit | One writer wins, 409 includes the latest note, sender reloads and retries, and receiver notes and patient audio persist. | B/P0 | NEW |
| FR-HOF-17 | Save and remove shift audio in a versioned form | Updates carry the base version and explicit null on removal. Successful save adopts the new version. | F/P0 | NEW |
| FR-HOF-18 | Reload the latest shift audio after a form edit conflict | The stale save shows conflict. Reload restores latest audio and version, and retry can save. | F/P0 | NEW |
| FR-HOF-19 | Save while a voice upload is pending | The save is blocked and repository receives no write until upload completes. | F/P0 | NEW |
| FR-HOF-20 | Record and upload in the handoff voice field, then keep or remove | Upload toggles busy state, success shows a player and removal changes the value only after confirmation. | F/P1 | NEW |
| FR-HOF-21 | Stop a short recording and deny microphone access in the handoff field | Both paths give feedback and leave the note empty. | F/P1 | NEW |
| FR-HOF-22 | Decode and clear handoff voice notes | Empty URL is ignored, levels are normalized, and per-patient voice removal serializes to null. | F/P1 | NEW |
| FR-HOF-23 | Fail to upload a replacement patient recording, then record again | The old note survives failure and saving is unblocked. Retry shows the exact new note. | F/P0 | NEW |
| FR-HOF-24 | Record and save a shift note and patient note on an existing handoff | The recipient reloads the same handoff and both distinct clips play on the native player. | D/P0 | NEW |


### Voice Bot commands and execution

Sources: VoiceBotCubit, VoiceCommandParser, AppVoiceActionExecutor and assistant routes and controller.

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-AST-02 | Interpret a command against a loopback provider with rate-limit, outage and success responses | 401 never reaches the provider. Upstream 429 and 500 are surfaced; valid proposal survives while unknown targets and unsupported actions are discarded. No writes persist. | B/P0 | NEW |
| FR-AST-03 | Turn streamed speech into an edited confirmation and execute once | Partial and final text flow into the proposal; only confirming sends the final edited payload. | F/P0 | NEW |
| FR-AST-04 | Disambiguate same-name doctors before sending | Both identities are offered and selection proposes the chosen doctor. | F/P0 | NEW |
| FR-AST-05 | Use AI for an unrecognized command only | Local success bypasses provider; free-form text invokes provider and shows its proposal. | F/P1 | NEW |
| FR-AST-06 | Submit a command unsupported by the local parser without AI | The bot shows a hint and the executor receives no action. | F/P1 | NEW |
| FR-AST-07 | Report denied speech permission | Microphone permission failure renders a user-facing message. | F/P1 | NEW |
| FR-AST-08 | Type a request while the recognizer is listening | Typing cancels listening and a late recognizer error cannot replace the confirm state. | F/P1 | NEW |
| FR-AST-09 | Report a missing speech language pack | The bot gives the dedicated speech-pack message. | F/P1 | NEW |
| FR-AST-10 | Dismiss a proposed action | Proposal is removed and the action is never executed. | F/P0 | NEW |
| FR-AST-11 | Parse voice message phrases with varied names and punctuation | Every phrase resolves to the exact intended target ID and preserves the message text. | F/P0 | NEW |
| FR-AST-12 | Say a person's name that also appears in a Needl name | Parser resolves explicit person commands to the person in the send and open-chat paths. | F/P0 | NEW |
| FR-AST-13 | Speak multiple names to identify an existing Needl | Parser selects the exact Needl target. | F/P1 | NEW |
| FR-AST-14 | Ask a same-name doctor to act | Parser returns clarification with both identities. | F/P0 | NEW |
| FR-AST-15 | Use speciality to distinguish two doctors with the same name | Correct specialist target is selected. | F/P1 | NEW |
| FR-AST-16 | Name a doctor absent from the available directory | Parser returns clarification with no guessed targets. | F/P0 | NEW |
| FR-AST-17 | Parse a patient handoff command with multiple bed numbers | Proposal includes exact person, beds and shift. | F/P0 | NEW |
| FR-AST-18 | Try to hand off a patient to a chat | Parser asks for clarification instead of proposing a group recipient. | F/P0 | NEW |
| FR-AST-19 | Parse navigation, alert, availability and search commands | The action carries the correct route, status or query. | F/P1 | NEW |
| FR-AST-20 | Parse a free-form question and empty input | Local parser does not fabricate a supported action. | F/P1 | NEW |
| FR-AST-21 | Decode server assistant proposal types | Supported proposal deserializes and unknown type is rejected. | F/P0 | NEW |
| FR-AST-22 | Fail a configured provider call and recover with a local command | The bot discards the failed proposal, shows a hint, and offers a reviewable handoff only after a new supported command. | F/P0 | NEW |
| FR-AST-23 | Confirm actions for an unconsented DM, a consented DM and a Needl | The executor cannot send to the denied DM and uses the exact expected DM and Needl identifiers after confirmation. | F/P0 | NEW |
| FR-AST-24 | Confirm a voice handoff with and without a shared group | No draft without a shared group. After confirmation with a group exactly one draft opens for review with the specified beds. | F/P0 | NEW |
| FR-AST-25 | Tap confirm again while a bot message write is pending | One confirmed proposal runs at most one write. A second confirmation while pending and reusing a removed proposal after completion both make no extra executor call. | F/P0 | NEW |
| FR-AST-26 | Inject final chat commands with varied wording, casing and recognition-like name variants | Confirmed person, Needl and space-channel commands navigate to the exact route IDs. | F/P0 | NEW |
| FR-AST-27 | Inject unknown and ambiguous chat names, cancel one proposal and confirm another | Unknown names offer no choices. Explicit selection and approval open only the selected namesake. | F/P0 | NEW |
| FR-AST-28 | Inject incomplete commands, cancel an active session, then observe timeout and duplicate finals | No premature action. Recovery opens one DM for the first final after stopping. | F/P0 | NEW |
| FR-AST-29 | Inject search, tab, status and read-all commands | Confirmation changes the exact routes, repository state and alert badge. | F/P1 | NEW |
| FR-AST-30 | Confirm chat with an expired session, then denied consent, then an authorized session | Failures stay on Home with feedback. Recovery opens only the intended DM. | F/P0 | NEW |

### Voice Assistant Android recognition

Sources: HomeDashboardPage, SpeechBridge, PlatformSpeechService, VoiceBotCubit, AppVoiceActionExecutor and the isolated Android device harness.

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-AST-31 | Replay Bala chat variants into the Android virtual microphone from Home | Capture is proven, every attempt yields the intended proposal, and confirming opens the exact existing DM. | D/P0 | NEW |
| FR-AST-32 | Replay Priya handoff commands into the Android virtual microphone from Home | Confirmation creates exactly one private draft per attempt with the correct recipient and bed, opens its editor and issues no submit or notification. | D/P0 | NEW |
| FR-AST-33 | Replay unknown, ambiguous and incomplete speech commands from Home | Unknown names and incomplete commands make no changes. Choosing and confirming a namesake opens only that DM. | D/P0 | NEW |
| FR-AST-34 | Recognize a prerecorded WAV through Android digital file input and confirm the resulting chat proposal | Android yields the intended text and confirmation opens the exact DM. The default device mode uses SpeechBridge and the hosted variant uses a verified native default-recognizer result. | D/P1 | NEW |
| FR-AST-35 | Inject final speech events on Android Home and confirm Bala's chat and Priya's handoff | The real app opens the exact DM, creates one draft with the expected recipient and bed, and opens its exact editor with no submission or notifications. | D/P0 | NEW |
| FR-AST-36 | Recognize digital chat WAVs for distinct people, similar names, an existing Needl and a space channel | Require the spoken command and correct target ID. Confirm one exact conversation from each applicable fixture and preserve recognition failures without opening a wrong target. | D/P1 | NEW |
| FR-AST-37 | Recognize digital handoff WAVs with and without bed details | Confirm the exact recipient and verify one persisted draft, exact editor ID, prefilled fields and zero submission or notification side effects per attempt. | D/P0 | NEW |
| FR-AST-38 | Recognize digital audio with missing, unknown, ambiguous, denied or cancelled commands and silence | Observe the implemented clarification or rejection, select a namesake only when intended, and check Home, confirmation and backend state for unintended changes. | D/P0 | NEW |
| FR-AST-39 | Recognize digital navigation and Search commands | Require confirmation before navigating to the exact route and verify the Search field's implemented initial state. | D/P1 | NEW |
| FR-AST-40 | Recognize digital message, availability and alert commands | Confirm and verify exact message persistence, signed-in availability, or actor-only mark-all-read against isolated synthetic data. | D/P1 | NEW |
| FR-AST-41 | Characterize repeated clean and controlled-noise speech on the hosted Android recognizer | Measure actual wording, intent, target, latency and app outcome. Require declared functional anchors and every safety check. Preserve safe failures at exploratory levels. | D/P1 | NEW |
| FR-AST-42 | Observe recognition under competing speech, background-only input, silence and ambiguous or incomplete commands | Assert unchanged route and persisted state before approval. Cancel unexpected actionable proposals, record hazards, and verify exact permitted choice and action. | D/P0 | NEW |

### v39 Assistant and session additions

Sources: VoiceCommandParser, VoiceBotCubit, VoiceBotPanel, AuthInterceptor and the isolated repository test adapters.

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-AST-43 | Enter message commands with greeting openers and split names, then try the unsupported conversational opener before an open-chat command | Both message proposals target the exact doctor with the intended text. The unsupported chat phrasing produces no action and no command executes without confirmation. | F/P1 | NEW |
| FR-AST-44 | Enter a similar-sounding unknown name, dismiss, repeat, explicitly select the suggested doctor, then confirm | An unmatched proposal offers suggestions without a guessed choice. Cancellation does nothing. Selection restores the exact target and message, and only confirmation sends it once. | F/P0 | NEW |
| FR-NAV-07 | Check expiry boundaries and submit a protected GET with an expired stored access token and a usable refresh token | Expiry at 30 seconds or closer qualifies for renewal. The protected request uses the refreshed token on its first attempt, and that token is stored. Malformed tokens skip the proactive check. | F/P0 | NEW |

### v39 messaging, workspace and diagnostics additions

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-VCE-17 | Play a voice note as its sender, an outsider, and its recipient with receipts off and on | The recipient's first valid play stores one timestamp, marks the direct message read and emits one update. Repeat plays preserve the timestamp. A text message cannot be marked played. | B/P1 | NEW |
| FR-NDL-56 | Set and remove a Needl group photo as a member | The group photo is shown on list and detail and each successful change records one matching activity. An outsider, an untrusted URL and a one-to-one chat cannot change it. The member's own photo is unchanged. | B/P1 | NEW |
| FR-SPC-07 | Set and clear a community photo using admin and member accounts | A new space has no group photo even when its member has an avatar. Only the admin can set a trusted photo or clear it. Failed writes preserve prior state. | B/P1 | NEW |
| FR-HOME-04 | Pin a mix of chats and spaces, hit the cap, unpin and sign in again | Pin order is newest first. Re-pinning moves the same ID without duplication. A foreign, malformed or eleventh pin is refused. The second session sees the persisted nine pins and the other account has no pins. | B/P1 | NEW |
| FR-THR-06 | Mention one colleague in a thread reply and reopen the thread | One reply retains the mentioned ID and its root increments once. Exactly one mention notification references the reply and goes to the intended recipient. | B/P1 | NEW |
| FR-SUP-06 | Report the same synthetic crash twice, with another account and after UTC midnight | The report count increments for the same account, fingerprint and UTC day. Another account or day gets an independent report. Reject anonymous and missing-message calls, cap stored fields and enforce the 30-day retention index. | B/P0 | NEW |

### v39 read receipts, preferences and notification reconciliation

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-PRO-06 | Cycle chat palette choices in light and dark and load a saved legacy wallpaper | Accent tokens follow the palette and default Vocle teal is restored. The removed wallpaper falls back to Clinical and a saved override affects only its chat. | F/P2 | NEW |
| FR-OFF-07 | Queue overlapping transcript warm requests with delayed repository responses | No prefetch starts before the initial delay. The queue runs at most two requests at a time, skips duplicate and already fresh chats, and caches the correct transcript for each ID. | F/P1 | NEW |
| FR-HOME-05 | Pin a row from its menu with a delayed response, then retry and unpin | Order updates immediately. A failed update restores the prior list. A retry uses the server's returned order and unpin removes the rank without disturbing remaining order. | F/P1 | NEW |
| FR-NOT-08 | Reconcile unread conversation history with timestamps at the freshness boundary | Older and boundary read entries are pruned. Fresh and server-unread entries survive reconciliation. Explicit clearing drops entries and cancels matching Android notification tags. | F/P1 | NEW |
| FR-AST-46 | Save two speech locales and invoke recognition and file transcription | The primary locale and ordered languages survive reloading and are sent to the platform bridge for both operations. Empty or invalid selections fall back to the default. | F/P1 | NEW |
| FR-VCE-18 | Play a synthetic voice bubble and apply receipt updates to sender and recipient views | Playback calls the receipt callback once. The sender receives one Played indicator after the update and the recipient view shows none, including on repeated updates. | F/P1 | NEW |

### v39 live accounts, tab gestures and support mail

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-AUTH-08 | Read the live synthetic account through profile and nested message routes while an independent database connection edits its state. | Each request reads current account state. Nested protect performs one account read. Recent activity does not trigger another last-seen write before 60 seconds. The next request rejects inactive or deleted accounts and sees restored profile edits. | B/P0 | NEW |
| FR-NAV-06 | Swipe from the middle of three inner tabs, overscroll the settled edge by 55 and 56 pixels, then swipe back and return from a child route. | Only the 56 px edge overscroll advances to the next main tab. Reversing the swipe and returning from the child route restore the selected inner tab. | F/P1 | NEW |
| FR-SUP-05 | Submit each support-ticket type with mail disabled, accepted, rejected and failing at transport. | Every submission returns 201 and stores one ticket. The disabled provider receives no calls. Each configured ticket produces one attempt with escaped HTML and no account phone. | B/P1 | NEW |

### v39 forwarding original text and media

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-MSG-14 | Forward synthetic text, photo, document and audio across two normal chats, replay each key, and try removed or inaccessible sources. | One durable copy per key and target. Original author, source IDs, captions and authorized media bytes survive forwarding again. Forwarded audio appears in normal chat. Unavailable sources do not produce a copy. | B/P1 | NEW |

### v39 Alerts filters and thread composer

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-NOT-07 | Mount Home and Alerts concurrently with mention, channel and handoff rows, then tap the filter pills and swipe between pages. | One shared first-page request. Each page shows its exact alert IDs. Filter selection tracks swipe and the pills have equal heights with centered labels. | F/P1 | NEW |
| FR-THR-07 | Select a member in the real thread composer, send a reply, then remove that mention before sending a second reply. | Both requests use the correct thread root. The first reply includes only the selected member ID. The second omits the deleted mention. | F/P1 | NEW |

### v39 inbox recovery and reaction reconciliation

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-DM-10 | Fail the first two Direct and Groups reads, recover with Retry, fail the next refresh and return from each detail route. | Direct retries once after three seconds and Groups once after two. Manual Retry restores exact rows. A failed refresh keeps those rows with the tab-specific retry bar, including after returning from detail. | F/P1 | NEW |
| FR-SOC-07 | Select two emoji reactions before acknowledgement, cancel and confirm removal of your reaction, then fail another add. | The picker remains open until Done. Requests carry ordered explicit states. Cancellation leaves all reactions intact, removal preserves the other doctor's reaction, and a failed add rolls back with a transient error banner. | F/P1 | NEW |

### v39 call signaling and terminal outcomes

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-CALL-01 | Start, answer and end a synthetic one-to-one voice call while relaying an offer, answer and ICE candidate. | Exactly one persisted call moves from ringing to active to ended. Only the counterpart receives each signal. Both receive one terminal event and the same duration. The matching timeline line exists and no call remains live. | B/P0 | NEW |
| FR-CALL-03 | Decline, cancel and let synthetic calls time out with two configured callee devices. | Each call has one correct terminal event and timeline line. Only missed outcomes create a missed-call alert. Each callee token receives one cancellation. Further accepts report the call ended. | B/P0 | NEW |
| FR-CALL-06 | Answer the same synthetic video call from two connected callee sockets concurrently. | Exactly one answer succeeds and one active record persists. The caller receives one acceptance and both callee sockets receive the answered event. | B/P0 | NEW |

### v39 busy calls, relay discovery and call push delivery

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-CALL-05 | Keep one synthetic call active while its caller tries a second call and a third doctor calls the engaged callee. | The second attempt from the caller creates no call. The busy callee produces one missed call and timeline row without ringing again. The original remains active and a later invite succeeds after it ends. | B/P0 | NEW |
| FR-CALL-07 | Fetch ICE configuration as a signed-in doctor before and after configuring a synthetic relay provider. | Anonymous requests are denied. STUN is present by default. Successful relay credentials append to STUN. Failed requests fall back to static TURN or STUN. The provider credential stays server-side. | B/P0 | NEW |
| FR-CALL-22 | Start and accept a synthetic incoming call with one failing provider token, then repeat with no callee tokens. | Each token gets one high-priority incoming payload with the default TTL, correct expiry and caller IDs, plus one cancellation. Provider failure or absent tokens preserve socket outcomes. | B/P1 | NEW |

### v39 invite eligibility and disconnect grace

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-CALL-04 | Attempt call invitations from unsupported or unavailable synthetic chats and accounts. | Malformed input, unavailable recipients and ineligible or blocked chats return the corresponding refusal. No call record, ring event or push is created. | B/P0 | NEW |
| FR-CALL-08 | Drop one caller socket, reconnect before grace, then lose all connections during active and ringing calls. | A surviving or recovered socket preserves the call. Losing the last active participant ends it. Losing the ringing caller cancels it. Losing the callee preserves ringing until timeout and later calls can start. | B/P0 | NEW |

### v39 Flutter call control, deadlines and teardown

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-CALL-10 | Deny outgoing and incoming media capture, then retry a video call with a mock recorder and camera. | Outgoing denial sends no invite. Answer denial declines once and shows permission guidance. A later video call acquires exactly its audio and video tracks. | F/P0 | NEW |
| FR-CALL-11 | Simulate an offline invite, early ICE, connecting and disconnection deadlines, recovery, and ICE failure. | Failed invite clears media. Early ICE applies after the remote description. The 30-second and 12-second timers end calls at their deadlines, recovery cancels the timer, and terminal failure releases media once. | F/P0 | NEW |
| FR-CALL-23 | End a connected test call and redial before its delayed close, then end the second call. | Each track, peer and renderer is disposed once. Queued ICE and old callbacks do not affect the next call. The call page closes, the ticker clears, and call mode is off after the second end. | F/P1 | NEW |

### v39 call controls and session boundaries

| ID | Actions | Expected result | Tier/priority | Classification |
|---|---|---|---|---|
| FR-CALL-02 | Open eligible and ineligible chat headers, start video and audio, and drive remote-track, connected, mute, camera, flip, speaker and back interactions. | Only an eligible one-to-one chat offers both call buttons. The video call rings the correct peer once, exposes independently controlled tracks and remote video, advances elapsed time and blocks Back. Audio has no video controls. | F/P0 | NEW |
| FR-CALL-09 | Read synthetic session state, check ordinary account and role boundaries, relay signaling at the documented size limit and decline via REST. | Participants observe matching live state. Invalid credentials, inaccessible calls and wrong-role actions are refused. The boundary payload is delivered once and the oversized one is refused. REST decline ends the call once. | B/P0 | NEW |
