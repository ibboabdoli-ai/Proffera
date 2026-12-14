# Quote receipts and Marketplace alerts

## Release and rollback

Apply `db/migrations/20261214_0081_quote_request_notifications.sql` to the intended Neon database before deploying this version. Verify the table, indexes and `20261214_0081` ledger row. The ledger timestamp is the cutover. Earlier requests and internal rematches are excluded. The migration itself sends nothing and adds no triggers.

Verify Brevo sender configuration (`BREVO_API_KEY` and `LEAD_FROM_EMAIL`), a single active super admin with a current account email, and the authenticated scheduler at `/api/cron/marketplace-auto-worker`. The Marketplace worker switches continue to control invitations. Customer receipts and operator notices run independently of those switches. Preview requires its isolated database, separate Brevo key and redirected recipient. Local development skips dispatch.

For rollback, restore the previous application and keep the ledger. Sending stops while the old version runs. Work created since cutover can resume on reactivation. Check outstanding work before reactivation and preserve accepted or uncertain records to avoid replay.

## What to check

- A new public submission schedules two messages after persistence. A duplicate submission within the existing deduplication window reuses its reference. The administrator receives the reference, service, city and a link to the authenticated Marketplace panel. The customer receives an acknowledgement in Swedish or English and a private link to `/offertstatus`.
- Only a SHA-256 digest of the random 256-bit key is stored. The browser sends the fragment key as a bearer token. Status responses expire after 30 days and expose only a reference, language and coarse status. Do not copy the full link into logs or tickets.
- A matching run with no eligible contact can expedite the missing-invitation alert. Otherwise the scheduler checks it after 15 minutes. A separate check runs after 24 hours for requests with no offer. Held and closed requests are excluded from these reminders. Delivery failures or uncertain sends get one operator alert per request.
- `/admin/marketplace` shows recent problems even when the mail service is unavailable. An accepted message has a provider receipt. Confirm actual delivery or bounce using that identifier in Brevo. The scheduler reports HTTP 207 for a partial notification failure. Configuration errors and rate limits get up to three attempts with a minimum 15-minute delay. A timeout or interrupted send needs manual reconciliation before any resend.
- For a company that confirms its service area, open its candidate entry as a super admin. Select the relevant service, record the confirmed radius in whole kilometres (1–300), include the source and date without personal details, and check the confirmation box. Only eligible, unclaimed published profiles can receive an admin radius. Remove an admin confirmation from the recent confirmations panel. Both actions are audited and invalidate the public profile cache. After claiming the company, a verified owner can replace that documented radius by confirming their own. Website and unrelated administrative evidence retain their existing protections. Inferred distance alone cannot authorize an automatic invitation.

## Verification

Use synthetic requests in an isolated database with mocked provider traffic or the controlled Preview sink. Check one admin and one customer message, rerun the scheduler, and verify no duplicates. Check an expired key, a closed request, no eligible company, no offer and an interrupted delivery. Confirm and withdraw a service radius only on an isolated fixture. Never replay a real customer request to test mail.
