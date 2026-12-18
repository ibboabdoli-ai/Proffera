# Proffera V1 Marketplace Production Pilot Runbook

This runbook prepares the evidence collection path for the controlled Proffera V1 Marketplace Production pilot. It is **preparation only**. It does not authorize any restricted Production action.

The stable completion requirements remain in `docs/V1_LAUNCH_EVIDENCE_CONTRACT.json`. GitHub issue #548 remains the live execution/evidence board.

## 1. Safety boundary

Before any state-changing Production pilot step:

- obtain fresh explicit owner approval for the exact real-world action being performed;
- treat provider activation, provider/customer outreach, Production Marketplace pilot execution, Production geocoding, Production DB/data writes, migrations, payment/provider configuration, and Vercel/Neon/QStash/scheduler/config/secret mutation as separately restricted;
- never fabricate Quote Requests, Offers, ServiceJobs, reviews, provider eligibility, claim state, Workspace links, or Production evidence with direct SQL, forged sessions, synthetic rows, or admin shortcuts;
- never publish customer/provider PII, exact addresses, private coordinates, tokens, credentials, signing secrets, internal identifiers that reveal personal identity, or private request payloads in GitHub evidence;
- stop immediately if the deployed Production SHA is not the intended current `main`, required health evidence is not green, or a launch-critical P1 is open.

Read-only Production verification may be performed without state mutation.

## 2. Execution preflight

Capture a fresh checkpoint immediately before pilot execution:

1. Current `main` SHA.
2. Exact Vercel Production deployment tied to that SHA and deployment state.
3. Fresh Production runtime-error check.
4. Open PR inventory and changed-file/graph overlap for any active V1 lane.
5. Required exact-head CI / CodeQL / E2E / security / PostgreSQL / Production-base-health evidence for the release-impacting head.
6. Current-head CodeRabbit/Codex evidence and unresolved review-thread count.
7. Current P1 issue inventory.
8. Current Directory/provider authority status needed by the candidate flow.

Do not reuse a historical checkpoint when any relevant head or deployment has moved.

## 3. Candidate rules

Use a genuine controlled provider/customer path only.

For the provider candidate:

- prefer an owner-controlled or otherwise explicitly authorized real company already intended for controlled validation;
- require canonical official identity/ownership evidence;
- require the real claim/Workspace-link path;
- require current service and service-area authority from the existing verified flow;
- fail closed if location/workplace/service-base authority is stale, ambiguous, conflicting, missing, or outside the approved pilot policy;
- if provider activation is not already complete, stop and obtain the separate fresh approval before activating anything.

For the customer side:

- use a genuine application request through the public product flow;
- use non-sensitive test wording and the minimum real-world data required by the application;
- do not use a real uninvolved customer or send external outreach without explicit approval.

### Pre-submission outreach containment — hard gate

Operator path after migration 0079 and matching application deployment are verified in isolated Preview:

1. As super admin, open `/admin/marketplace/pilot` and pause Marketplace outreach **before** customer Submit. Confirm the page shows `PAUSAD`. A request created during this pause must display scope `held` when looked up by reference; it remains held after the global pause is lifted.
2. With the pause still active, enter that request's reference and approve each exact Directory profile ID plus business email. Confirm the intended company is among the request's current match candidates; automatic matching ranks and displays only its top five. Record fresh owner approval for each profile/email pair before ticking the confirmation. Confirm the request displays scope `allowlist` and only the intended pairs. If any unexpected request or recipient appears, use the same page's cancellation action before resuming.
3. Resume from the same page only after the approved set is confirmed. The database guard must reject all other profile/email pairs on both invitation reservation and provider claim. A held request created during the pause for another customer stays held; only explicitly release such a request to normal matching after the operator has checked its intended handling.
4. To abort an open held or allowlisted pilot request, look up its reference on the same page and choose **Avbryt förfrågan och återkalla inbjudningar**. The application first pauses new dispatch claims, then commits quote status `cancelled`, then revokes invitation rows and rotates quote-access tokens in a separate statement. The closed quote immediately blocks guest access and new offers while revocation finishes; opt-out credentials remain valid. A held/allowlisted cancellation cannot be reopened. If revocation fails, the pause and closed quote remain in place; use **Försök återkalla inbjudningar igen** on the same page and verify all active invitations are gone. Any provider email already accepted by the external provider before the pause or cancellation may still arrive; the linked quote access is blocked by cancellation.

If the customer later requests a rematch after a ServiceJob, the replacement Quote Request from a held or allowlisted source starts held. Approve fresh profile/email pairs against the new reference while paused; prior recipients are excluded from rematch matching. The normal-release action is unavailable for this restricted replacement.

Do not treat these source instructions as proof that the migration, Preview behavior, or Production control is live. Prove the isolated PostgreSQL tests and an isolated Preview Submit → restrict → invite → cancel path first. Production migration, real outbound outreach, and pilot Submit remain separately approval-gated.

Treat a newly created Production Quote Request as outreach-capable immediately: the normal submit path can schedule a targeted Marketplace Auto Worker kick, and the recurring worker can revisit an open request later. Do **not** press Submit until all of the following are proven from the current deployed application and read-only data:

1. **Application-enforced recipient containment proof.** Before submission, prove that the deployed application itself enforces a per-request allowlist for every outreach path, or prove an application-enforced freeze of all matching inputs that makes the recipient set immutable for the entire pilot window. The containment must cover the event-driven kick, recurring worker, later waves, fallback/rematch paths, and providers that could become eligible after submission. Every permitted recipient must also have fresh party-specific owner approval. A read-only snapshot of current eligibility, a service/location combination that happens to have one eligible provider, operator timing, or a manual expectation that no new provider will become eligible is not sufficient. If neither an application-enforced allowlist nor a proven application-enforced immutable matching freeze exists, classify the Production pilot as blocked and stop before Submit.
2. **Application-supported cancellation proof.** Identify and verify a supported application path that can terminate the request before continuing the pilot and prevents future worker processing of that request. The same containment procedure must also cancel, suppress or otherwise make unusable any still-open invitations created before cancellation. Prove this procedure in an isolated non-Production environment before relying on it in Production. Direct SQL, forged state, secret/config changes or ad-hoc database edits are not acceptable cancellation mechanisms.
3. **Operator stop procedure.** Record the exact UI/admin route and expected terminal states to use if the request, invitation set or recipient set differs from the approved plan. If the required supported cancellation/containment path does not exist or has not been proven, classify the Production pilot as blocked and stop before Submit.

After submission, assume outreach may already have started. The later abort conditions are defense in depth and must not be treated as a substitute for this pre-submission containment gate.

## 4. Genuine lifecycle to prove

The controlled pilot must exercise the application itself in this order:

1. **Discover / Search** — customer finds a relevant service/provider path.
2. **Request** — customer submits a valid Quote Request and invalid input still fails clearly.
3. **Matching / Invitation** — the normal matching policy selects an eligible provider and the normal invitation path is used.
4. **Provider view** — the provider opens the genuine invitation/Marketplace view.
5. **Offer** — the provider submits a real Offer through the application.
6. **Compare / Select** — the customer sees persisted offer state and selects the intended Offer.
7. **ServiceJob** — selection creates or links exactly the correct ServiceJob.
8. **Real service delivery prerequisite** — do not mark the Production ServiceJob complete merely to exercise the application path. Completion requires that the selected provider has actually delivered the real agreed service to the participating customer. If the pilot is application-only, simulated, cancelled, or no real service is delivered, stop here; leave completion and verified-review Production evidence `UNVERIFIED`.
9. **Complete** — only after genuine service delivery, the truthful completion transition is performed through the normal application flow.
10. **Verified Review** — only after genuine service delivery and truthful completion may the eligible customer submit a truthful review based on the real delivered service. Never create a review solely to close the pilot or manufacture Production reputation evidence.

Do not skip an application boundary by writing directly to the database, and do not create permanent Production completion/review history for work that did not actually occur.

## 5. Evidence map

Map evidence to the V1 contract criteria below. A successful source merge or Preview test is not Production proof.

### Customer / Marketplace

- `customer.discovery_request`
- `customer.matching_invitation_offer`
- `customer.offer_compare_selection`
- `customer.selection_service_job`
- `customer.completed_verified_review`
- `customer.marketplace_tenant_isolation`

### Provider

- `provider.onboarding_claim_workspace`
- `provider.services_service_areas`
- `provider.receive_respond`
- `provider.sole_trader_privacy` when the candidate uses the sole-trader path

### Release quality

Reconfirm the applicable platform criteria at the same Production checkpoint, especially:

- `platform.login_session`
- `platform.i18n_parity`
- `platform.mobile_pwa`
- `platform.directory_scheduler_neon`
- `platform.release_exact_sha_gates`

Billing and PostHog keep their own contract evidence requirements and must not be marked complete merely because the Marketplace pilot succeeds.

## 6. Evidence capture format

For each lifecycle boundary record only the minimum safe evidence:

- timestamp;
- exact Production `main` SHA and Vercel deployment ID;
- criterion ID;
- route or application boundary exercised;
- redacted/non-sensitive object reference when needed for correlation;
- expected state;
- observed state;
- tenant/workspace isolation assertion;
- relevant runtime/log correlation ID only when it contains no secret or PII;
- pass/fail and any rollback/stop action.

Store secrets and private customer/provider data nowhere in GitHub evidence. Redact or hash references when a raw identifier is not necessary.

## 7. Abort conditions

Stop the pilot and do not continue to the next state if any of these occurs:

- wrong Production SHA/deployment;
- new launch-critical P1;
- 5xx/runtime error on the pilot boundary;
- cross-Workspace/tenant data exposure;
- stale or invalid provider/location authority;
- invitation or outreach would reach a party not explicitly approved for the pilot;
- exact address, coordinates, private identifier, token, or secret leaks into public output/log/evidence;
- duplicated Offer, ServiceJob, completion, or review side effect;
- application state differs from the persisted canonical state;
- completing the next step would require a restricted action not covered by fresh explicit approval.

Record the failure as evidence; do not repair Production state with direct DB writes.

## 8. Completion rule

The pilot is complete only when:

- the genuine lifecycle reaches the verified-review end state without bypasses;
- required tenant-isolation assertions hold;
- runtime health remains acceptable on the exact deployed SHA;
- every affected V1 criterion has the required evidence kind recorded;
- any criterion requiring `human_approval` has that explicit approval;
- issue #548 is reconciled against the fresh final state.

If any required evidence kind remains absent, classify the criterion as `UNVERIFIED`, not `DONE` and not automatically `MISSING`.
