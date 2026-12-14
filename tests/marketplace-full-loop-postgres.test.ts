import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSql: vi.fn(),
  marketplaceGuestInvitationEmailConfigured: vi.fn(() => true),
  sendMarketplaceGuestInvitationEmail: vi.fn(),
  sendMarketplaceCustomerComparisonEmail: vi.fn(),
  sendVerifiedReviewInvitationEmail: vi.fn(),
  getDirectoryGuestLeadMatch: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/admin-authorization", () => ({
  getAdminForArea: async () => ({ role: "super_admin", userId: "synthetic-pilot-admin" }),
}));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));
vi.mock("@/features/email/marketplace-guest-invitation-email", () => ({
  marketplaceGuestInvitationEmailConfigured: mocks.marketplaceGuestInvitationEmailConfigured,
  sendMarketplaceGuestInvitationEmail: mocks.sendMarketplaceGuestInvitationEmail,
}));
vi.mock("@/features/email/marketplace-customer-comparison-email", () => ({
  sendMarketplaceCustomerComparisonEmail: mocks.sendMarketplaceCustomerComparisonEmail,
}));
vi.mock("@/features/email/review-invitation-email", () => ({
  sendVerifiedReviewInvitationEmail: mocks.sendVerifiedReviewInvitationEmail,
}));
vi.mock("@/features/matching/directory-guest-single", () => ({
  getDirectoryGuestLeadMatch: mocks.getDirectoryGuestLeadMatch,
}));

import { POST as postPilotControl } from "@/app/api/admin/marketplace/pilot-control/route";
import { getMarketplaceInvitationSummaries } from "@/features/matching/marketplace-invitation-state";
import { storeQuoteRequest } from "@/features/quote-request/persistence";
import {
  getMarketplaceCustomerComparison,
  notifyMarketplaceCustomerOfferAvailableFromGuestToken,
  selectMarketplaceCustomerOffer,
} from "@/lib/marketplace-customer-comparison";
import {
  getMarketplaceGuestQuoteView,
  hashMarketplaceGuestToken,
  sendMarketplaceGuestQuoteInvitation,
  submitMarketplaceGuestQuote,
} from "@/lib/marketplace-guest-quote";
import { getMarketplaceGuestQuoteView as getMarketplaceGuestHumanView } from "@/lib/marketplace-guest-quote-human-view";
import { processMarketplaceAutoWorker } from "@/lib/marketplace-auto-worker";
import { requestMarketplaceRematchByCustomerToken } from "@/lib/marketplace-rematch";
import { prepareMarketplaceRematchWork } from "@/lib/marketplace-rematch-worker";
import {
  getMarketplaceServiceJobForCustomerToken,
  getMarketplaceServiceJobForGuestToken,
  transitionMarketplaceServiceJobByGuestToken,
} from "@/lib/marketplace-service-jobs";
import {
  deliverMarketplaceServiceJobReviewInvitation,
  getMarketplaceVerifiedReviewPreviewByHash,
  submitMarketplaceVerifiedReviewByHash,
} from "@/lib/marketplace-verified-review";
import { hashVerifiedReviewToken } from "@/lib/verified-review-token";

const RUN_POSTGRES_INTEGRATION =
  process.env.PROFFERA_POSTGRES_INTEGRATION === "1";

const baseline = readFileSync(
  join(process.cwd(), "tests/fixtures/marketplace-guest-production-baseline.sql"),
  "utf8",
);

const verifiedReviewPrerequisites = readFileSync(
  join(process.cwd(), "tests/fixtures/verified-review-production-prerequisites.sql"),
  "utf8",
);

const authMigration = "20260616_0001_better_auth_core_schema.sql";
const reviewMigration = "20260729_0019_website_reviews.sql";
const migrationFiles = [
  "20260812_0044_company_directory_official_facts.sql",
  "20260819_0048_company_directory_scb_enrichment.sql",
  "20260820_0049_marketplace_guest_quotes.sql",
  "20260820_0050_marketplace_guest_dispatch_claim.sql",
  "20260820_0051_marketplace_guest_runtime_eligibility.sql",
  "20260821_0052_marketplace_guest_final_hardening.sql",
  "20260821_0054_marketplace_guest_status_validation.sql",
  "20260821_0056_quote_request_customer_location.sql",
  "20260822_0059_quote_request_verified_address.sql",
  "20260822_0060_marketplace_customer_comparison.sql",
] as const;

const serviceJobMigration = "20260822_0063_marketplace_service_jobs_verified_reviews.sql";

type SqlRows = Record<string, unknown>[];
type SqlQuery = Promise<SqlRows>;
type SqlTag = ((strings: TemplateStringsArray, ...values: unknown[]) => SqlQuery) & {
  transaction: (
    callback: (transactionSql: SqlTag) => SqlQuery[],
    options?: unknown,
  ) => Promise<SqlRows[]>;
};

function docker(args: string[]) {
  return execFileSync("docker", args, { encoding: "utf8" }).trim();
}

function createPgSql(client: Client, afterReservation?: () => Promise<void>): SqlTag {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = strings[0] ?? "";
    const params: unknown[] = [];
    for (let index = 0; index < values.length; index += 1) {
      params.push(values[index]);
      text += `$${params.length}${strings[index + 1] ?? ""}`;
    }
    const result = await client.query(text, params);
    if (afterReservation && /^\s*insert into marketplace_quote_invitations\b/i.test(text) && result.rowCount) {
      await afterReservation();
    }
    return result.rows as SqlRows;
  }) as SqlTag;

  sql.transaction = async (callback) => {
    await client.query("begin");
    try {
      const queries = callback(sql);
      const results = await Promise.all(queries);
      await client.query("commit");
      return results;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  };

  return sql;
}

async function applyMigration(client: Client, file: string) {
  const sql = readFileSync(join(process.cwd(), "db/migrations", file), "utf8");
  await client.query(sql);
}

function tokenFromUrl(rawUrl: string, marker: string) {
  const url = new URL(rawUrl);
  const index = url.pathname.indexOf(marker);
  if (index < 0) throw new Error(`Expected ${marker} in ${url.pathname}`);
  return decodeURIComponent(url.pathname.slice(index + marker.length).split("/")[0] ?? "");
}

if (RUN_POSTGRES_INTEGRATION) {
  describe.sequential("Marketplace full loop PostgreSQL proof", () => {
    let containerName = "";
    let connectionString = "";
    let client: Client;
    const baseUrl = "https://marketplace-integration.proffera.test";
    const profileId = "d47fbfa7-e462-4ff0-8cef-fd2386780214";
    const providerEmail = "offers@integration-firm.test";

    const primaryProvider = {
      profileId,
      recipientEmail: providerEmail,
      organizationNumber: "5566778899",
      companyName: "Integration Rör AB",
      slug: "integration-ror-ab",
    };
    const secondProvider = {
      profileId: "29030dea-8fb2-46ac-a31a-f38d23c15cbe",
      recipientEmail: "offers@second-firm.test",
      organizationNumber: "5566778808",
      companyName: "Integration Vatten AB",
      slug: "integration-vatten-ab",
    };

    async function waitForPostgres() {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const probe = new Client({ connectionString });
        try {
          await probe.connect();
          await probe.query("select 1");
          await probe.end();
          return;
        } catch (error) {
          lastError = error;
          await probe.end().catch(() => undefined);
          await delay(500);
        }
      }
      throw lastError ?? new Error("PostgreSQL test container did not become ready");
    }

    async function insertAuthorityRaceInvitation(token: string, suffix: string) {
      const quote = await client.query<{ id: string }>(`
        insert into quote_requests (
          category, service_type, city, postal_code, description,
          preferred_date, contact_name, contact_email, contact_phone,
          consent_accepted, status, reference_id
        ) values (
          'vvs', 'Rörmokare', 'Södertälje', '15100', 'Authority race regression',
          '2030-01-15', 'Race Customer', 'race.customer@example.test', '0700000000',
          true, 'submitted', $1
        )
        returning id::text
      `, [`PF-RACE-${suffix}`]);
      const quoteRequestId = String(quote.rows[0]?.id ?? "");
      const tokenHash = hashMarketplaceGuestToken(token);
      const invitation = await client.query<{ id: string }>(`
        insert into marketplace_quote_invitations (
          quote_request_id, profile_id, recipient_email, token_hash, status,
          wave, match_score, match_reasons, contact_basis, expires_at,
          created_by_admin_user_id
        ) values (
          $1::uuid, $2::uuid, $3, $4, 'sent',
          1, 90, '[]'::jsonb, 'official_business_register', now() + interval '1 day',
          'authority-race-test'
        )
        returning id::text
      `, [quoteRequestId, profileId, `offers+${suffix}@integration-firm.test`, tokenHash]);
      return {
        quoteRequestId,
        invitationId: String(invitation.rows[0]?.id ?? ""),
        tokenHash,
      };
    }

    beforeAll(async () => {
      containerName = `proffera-marketplace-loop-${process.pid}-${Date.now()}`;
      docker([
        "run", "--rm", "-d", "--name", containerName,
        "-e", "POSTGRES_PASSWORD=postgres",
        "-e", "POSTGRES_USER=postgres",
        "-e", "POSTGRES_DB=proffera_test",
        "-p", "127.0.0.1::5432",
        "postgres:16-alpine",
      ]);
      const portLine = docker(["port", containerName, "5432/tcp"]).split(/\r?\n/u)[0] ?? "";
      const port = portLine.match(/:(\d+)$/u)?.[1];
      if (!port) throw new Error(`Could not resolve PostgreSQL port from: ${portLine}`);
      connectionString = `postgres://postgres:postgres@127.0.0.1:${port}/proffera_test`;
      await waitForPostgres();
      client = new Client({ connectionString });
      await client.connect();
      await applyMigration(client, authMigration);
      await client.query(baseline);
      await applyMigration(client, reviewMigration);
      for (const file of migrationFiles) await applyMigration(client, file);
      await client.query(verifiedReviewPrerequisites);
      await applyMigration(client, serviceJobMigration);
      await applyMigration(client, "20260822_0064_marketplace_rematch_requests.sql");
      await applyMigration(client, "20260823_0066_production_schema_ledger.sql");
      await applyMigration(client, "20261201_0079_marketplace_pilot_controls.sql");
      mocks.getSql.mockReturnValue(createPgSql(client));
    }, 120_000);

    beforeEach(async () => {
      vi.clearAllMocks();
      mocks.getSql.mockReturnValue(createPgSql(client));
      mocks.marketplaceGuestInvitationEmailConfigured.mockReturnValue(true);
      process.env.BREVO_API_KEY = "integration-brevo-key";
      process.env.LEAD_FROM_EMAIL = "Proffera <lead@proffera.se>";
      process.env.CUSTOMER_PORTAL_SECRET = "integration-customer-portal-secret";
      process.env.NEXT_PUBLIC_APP_URL = baseUrl;
      delete process.env.MARKETPLACE_AUTO_WORKER_NOT_BEFORE;

      await client.query(`
        truncate table website_reviews,
          website_review_invitations,
          marketplace_service_job_events,
          marketplace_service_jobs,
          marketplace_quote_customer_access,
          marketplace_quote_offers,
          marketplace_outreach_suppressions,
          marketplace_quote_invitations,
          company_directory_official_facts,
          admin_audit_logs,
          quote_requests,
          company_directory_profiles,
          workspaces cascade
      `);

      await client.query("update marketplace_outreach_control set paused = false");
      await seedEligibleProvider(primaryProvider);

      mocks.sendMarketplaceGuestInvitationEmail.mockResolvedValue({
        ok: true,
        providerMessageId: "guest-email-1",
      });
      mocks.sendMarketplaceCustomerComparisonEmail.mockResolvedValue({
        ok: true,
        providerMessageId: "customer-email-1",
      });
      mocks.sendVerifiedReviewInvitationEmail.mockResolvedValue({
        ok: true,
        providerId: "review-email-1",
      });
    });

    async function seedEligibleProvider(provider: typeof primaryProvider) {
      await client.query(`
        insert into company_directory_profiles (
          id, organization_number, organization_kind, legal_name, display_name,
          is_active, category_slug, city, municipality, public_slug,
          publication_status, quality_score, privacy_blocked, auto_public_eligible
        ) values (
          $1, $2, 'juridical_person', $3, $3,
          true, 'vvs', 'Södertälje', 'Södertälje', $4,
          'published', 95, false, true
        )
      `, [provider.profileId, provider.organizationNumber, provider.companyName, provider.slug]);
      const profileTokens = await client.query<{ updated_at: string; last_synced_at: string }>(`
        select updated_at::text, last_synced_at::text
        from company_directory_profiles
        where id = $1
      `, [provider.profileId]);
      const profileUpdatedToken = String(profileTokens.rows[0]?.updated_at ?? "");
      const profileLastSyncedToken = String(profileTokens.rows[0]?.last_synced_at ?? "");

      await client.query(`
        insert into company_directory_official_facts (
          profile_id, advertising_blocked, ongoing_procedures,
          source_payload_hash, last_synced_at
        )
        values ($1, false, '[]'::jsonb, 'official-facts-hash', $2::timestamptz)
      `, [provider.profileId, profileLastSyncedToken]);

      const factsTokens = await client.query<{ last_synced_at: string }>(`
        select last_synced_at::text
        from company_directory_official_facts
        where profile_id = $1
      `, [provider.profileId]);
      const factsLastSyncedToken = String(factsTokens.rows[0]?.last_synced_at ?? "");

      await client.query(`
        insert into company_directory_scb_enrichment (
          profile_id, organization_number, observed_company_name, email,
          workplaces, provenance, conflicts, source_payload_hash, last_synced_at
        )
        values (
          $1, $2, $3, $4,
          $5::jsonb, $6::jsonb, '[]'::jsonb, 'scb-hash', now()
        )
      `, [
        provider.profileId,
        provider.organizationNumber,
        provider.companyName,
        provider.recipientEmail,
        JSON.stringify([{
          visitingAddress: {
            addressLine: "Storgatan 1",
            postalCode: "15100",
            city: "Södertälje",
          },
          municipality: "Södertälje",
        }]),
        JSON.stringify({
          comparisonSnapshot: {
            profileUpdatedToken,
            officialFactsLastSyncedToken: factsLastSyncedToken,
          },
        }),
      ]);
    }

    afterAll(async () => {
      delete process.env.BREVO_API_KEY;
      delete process.env.LEAD_FROM_EMAIL;
      delete process.env.CUSTOMER_PORTAL_SECRET;
      delete process.env.NEXT_PUBLIC_APP_URL;
      await client?.end().catch(() => undefined);
      if (containerName) {
        try {
          docker(["stop", containerName]);
        } catch {
          // --rm can remove a failed container first.
        }
      }
    }, 30_000);

    async function pilotControl(action: string, fields: Record<string, string> = {}) {
      const response = await postPilotControl(new Request(`${baseUrl}/api/admin/marketplace/pilot-control`, {
        method: "POST",
        headers: { origin: baseUrl },
        body: new URLSearchParams({ action, ...fields }),
      }));
      expect(response.status).toBe(303);
      return new URL(response.headers.get("location") ?? "", baseUrl).searchParams.get("result");
    }

    async function storeSyntheticQuote() {
      const stored = await storeQuoteRequest({
        category: "vvs",
        serviceType: "Rörmokare",
        addressLine1: "",
        locationSource: "geolocation",
        latitude: 59.1955,
        longitude: 17.6253,
        city: "Södertälje",
        postalCode: "15100",
        description: "Integration request for a leaking kitchen pipe.",
        preferredDate: "2030-01-15",
        contactName: "Anna Integration",
        contactEmail: "anna.integration@customer.test",
        contactPhone: "0701234567",
        consentAccepted: true,
      }, undefined, "sv");
      expect(stored).toMatchObject({ ok: true, created: true });
      if (!stored.ok) throw new Error(stored.message);
      return stored;
    }

    it("releases an ordinary held request through the operator route and protects normal matching from pilot cancellation", async () => {
      expect(await pilotControl("pause")).toBe("paused");
      const { referenceId: reference } = await storeSyntheticQuote();
      expect(await pilotControl("release", { reference, confirmOpenMatching: "yes" })).toBe("released");
      const audit = await client.query(`
        select previous_value, new_value from admin_audit_logs where action = 'marketplace.pilot_hold_released'
      `);
      expect(audit.rows).toEqual([{
        previous_value: { reference_id: reference, scope: "held" },
        new_value: { reference_id: reference, scope: "normal" },
      }]);
      expect(await pilotControl("resume")).toBe("resumed");
      expect(await pilotControl("cancel", { reference })).toBe("not_cancellable");
      const state = await client.query(`
        select request.status, request.marketplace_outreach_scope, control.paused
        from quote_requests request cross join marketplace_outreach_control control
        where request.reference_id = $1
      `, [reference]);
      expect(state.rows).toEqual([{ status: "submitted", marketplace_outreach_scope: "normal", paused: false }]);
    });

    it.each(["normal", "allowlist"])("releases a paused draft rematch only when its source is unrestricted (%s)", async (sourceScope) => {
      const guestToken = "m".repeat(43);
      const { quoteRequestId } = await insertAuthorityRaceInvitation(guestToken, "rematch");
      await client.query("update quote_requests set marketplace_outreach_scope = $1 where id = $2", [sourceScope, quoteRequestId]);
      const offer = await submitMarketplaceGuestQuote({
        token: guestToken, priceKind: "fixed", amountMinor: 125000, availableDate: null, companyNote: "Syntetisk offert.",
      });
      if (!offer.ok) throw new Error(offer.code);
      expect(await notifyMarketplaceCustomerOfferAvailableFromGuestToken({ guestToken, baseUrl })).toMatchObject({ ok: true });
      const customerToken = tokenFromUrl(mocks.sendMarketplaceCustomerComparisonEmail.mock.calls[0]?.[0].comparisonUrl, "/offert/jamfor/");
      expect(await selectMarketplaceCustomerOffer(customerToken, offer.offerId)).toMatchObject({ ok: true });
      expect(await transitionMarketplaceServiceJobByGuestToken({
        token: guestToken, nextStatus: "provider_cancelled", reason: "Synthetic cancellation",
      })).toMatchObject({ ok: true });

      expect(await pilotControl("pause")).toBe("paused");
      const replacement = await requestMarketplaceRematchByCustomerToken({ token: customerToken });
      if (!replacement.ok) throw new Error(replacement.code);
      const { rematchQuoteRequestId, rematchReferenceId } = replacement.rematch;
      const state = () => client.query("select status, marketplace_outreach_scope from quote_requests where id = $1", [rematchQuoteRequestId]);
      expect((await state()).rows).toEqual([{ status: "draft", marketplace_outreach_scope: "held" }]);
      const ordinary = sourceScope === "normal";
      expect(await pilotControl("release", { reference: rematchReferenceId, confirmOpenMatching: "yes" }))
        .toBe(ordinary ? "released" : "not_released");
      expect(await pilotControl("resume")).toBe("resumed");
      expect((await prepareMarketplaceRematchWork()).has(rematchQuoteRequestId)).toBe(ordinary);
      expect((await state()).rows).toEqual([ordinary
        ? { status: "submitted", marketplace_outreach_scope: "normal" }
        : { status: "draft", marketplace_outreach_scope: "held" }]);
      expect(mocks.sendMarketplaceGuestInvitationEmail).not.toHaveBeenCalled();
    });

    it("cancels a held quote through the operator route, stops dispatch and allows a retry", async () => {
      expect(await pilotControl("pause")).toBe("paused");
      const { referenceId: reference } = await storeSyntheticQuote();
      expect(await pilotControl("resume")).toBe("resumed");
      expect(await pilotControl("cancel", { reference })).toBe("cancelled");
      expect(await pilotControl("cancel", { reference })).toBe("cancelled");
      const state = await client.query(`
        select request.status, control.paused,
               (select count(*)::int from admin_audit_logs where action = 'quote_request.status_updated') as closures
          from quote_requests request cross join marketplace_outreach_control control
         where request.reference_id = $1
      `, [reference]);
      expect(state.rows).toEqual([{ status: "cancelled", paused: true, closures: 1 }]);
      expect(mocks.sendMarketplaceGuestInvitationEmail).not.toHaveBeenCalled();
    });

    it("restricts a submitted quote to one address and revokes its delivered link through the operator route", async () => {
      expect(await pilotControl("pause")).toBe("paused");
      const { referenceId: reference } = await storeSyntheticQuote();
      const request = await client.query<{ id: string }>(
        "select id::text from quote_requests where reference_id = $1 and marketplace_outreach_scope = 'held'",
        [reference],
      );
      expect(request.rows).toHaveLength(1);
      const invite = (recipientEmail: string) => sendMarketplaceGuestQuoteInvitation({
        quoteRequestId: request.rows[0].id, profileId, recipientEmail, adminUserId: "synthetic-pilot-admin", baseUrl,
      });

      expect(await pilotControl("allow", {
        reference, profileId, recipientEmail: providerEmail, confirmOwnerApproval: "yes",
      })).toBe("approved");
      expect(await invite(providerEmail)).toMatchObject({ ok: false, code: "outreach_paused" });
      expect(await pilotControl("resume")).toBe("resumed");
      expect(await invite("other@integration-firm.test")).toMatchObject({ ok: false, code: "recipient_not_allowlisted" });
      expect(mocks.sendMarketplaceGuestInvitationEmail).not.toHaveBeenCalled();
      expect(await invite(providerEmail)).toMatchObject({ ok: true });
      const message = mocks.sendMarketplaceGuestInvitationEmail.mock.calls[0][0];
      expect(message.recipientEmail).toBe(providerEmail);
      const token = tokenFromUrl(message.replyUrl, "/offert/svara/");
      expect(await getMarketplaceGuestHumanView(token)).toMatchObject({ quoteReferenceId: reference });

      expect(await pilotControl("cancel", { reference })).toBe("cancelled");
      expect(await getMarketplaceGuestHumanView(token)).toBeNull();
      expect(await pilotControl("cancel", { reference })).toBe("cancelled");
      expect(await pilotControl("release", { reference, confirmOpenMatching: "yes" })).toBe("not_released");
      expect(await pilotControl("resume")).toBe("resumed");
      expect(await getMarketplaceGuestQuoteView(token)).toBeNull();
      expect(await submitMarketplaceGuestQuote({
        token, priceKind: "fixed", amountMinor: 125000, availableDate: "2030-01-15", companyNote: "Synthetic offer",
      })).toMatchObject({ ok: false });
      expect(await invite(providerEmail)).toMatchObject({ ok: false, code: "quote_closed" });
      expect(mocks.sendMarketplaceGuestInvitationEmail).toHaveBeenCalledTimes(1);
      expect(mocks.sendMarketplaceCustomerComparisonEmail).not.toHaveBeenCalled();
    });

    async function mockWorkerMatch(referenceId: string, providers: (typeof primaryProvider)[]) {
      const request = await client.query<{
        id: string;
        reference_id: string;
        created_at: string;
      }>(`
        select id::text, reference_id, created_at::text
        from quote_requests
        where reference_id = $1
      `, [referenceId]);
      const quoteRequestId = String(request.rows[0]?.id ?? "");
      expect(quoteRequestId).toMatch(/^[0-9a-f-]{36}$/u);

      mocks.getDirectoryGuestLeadMatch.mockResolvedValue({
        ok: true,
        match: {
          lead: {
            id: quoteRequestId,
            reference_id: referenceId,
            category: "vvs",
            service_type: "Rörmokare",
            city: "Södertälje",
            postal_code: "15100",
            description: "Integration request for a leaking kitchen pipe.",
            status: "submitted",
            customer_latitude: 59.1955,
            customer_longitude: 17.6253,
            created_at: String(request.rows[0]?.created_at ?? new Date().toISOString()),
          },
          candidates: providers.map((provider) => ({
            profileId: provider.profileId,
            slug: provider.slug,
            companyName: provider.companyName,
            city: "Södertälje",
            municipality: "Södertälje",
            serviceSlug: "rormokare",
            serviceName: "Rörmokare",
            serviceCategory: "VVS",
            qualityScore: 95,
            score: 92,
            reasons: ["publicerad företagsprofil", "rätt kategori", "tjänstmatch"],
            distanceKm: 2,
            serviceAreaRadiusKm: 25,
            serviceAreaConfirmed: true,
            coverageState: "confirmed_inside",
            recipientEmail: provider.recipientEmail,
            contactBasis: "official_business_register",
          })),
          offers: [],
          radiusKm: 10,
        },
      });
      return quoteRequestId;
    }

    async function prepareSingleRecipientWorker() {
      expect(await pilotControl("pause")).toBe("paused");
      const { referenceId: reference } = await storeSyntheticQuote();
      expect(await pilotControl("allow", {
        reference, profileId, recipientEmail: providerEmail, confirmOwnerApproval: "yes",
      })).toBe("approved");
      expect(await pilotControl("resume")).toBe("resumed");
      const id = await mockWorkerMatch(reference, [primaryProvider]);
      const runWorker = () => processMarketplaceAutoWorker({
        baseUrl, targetReferenceIds: [reference], batchSize: 1, deadlineMs: 20_000,
      });
      const summary = async () => (await getMarketplaceInvitationSummaries([id])).get(id);
      return { id, runWorker, summary };
    }

    it("holds the fresh lease if outreach pauses between reservation and provider claim", async () => {
      const { id, runWorker, summary } = await prepareSingleRecipientWorker();
      // Pause after the real INSERT has committed, before the provider claim.
      mocks.getSql.mockReturnValue(createPgSql(client, async () => {
        expect(await pilotControl("pause")).toBe("paused");
      }));
      expect(await runWorker()).toMatchObject({ sent: 0, skipped: { delivery_outreach_paused: 1 } });
      mocks.getSql.mockReturnValue(createPgSql(client));
      expect(await pilotControl("resume")).toBe("resumed");
      expect((await client.query(`
        select status, provider_claimed_at from marketplace_quote_invitations where quote_request_id = $1
      `, [id])).rows).toEqual([{ status: "sending", provider_claimed_at: null }]);
      expect(await summary()).toMatchObject({ wave1Count: 1, totalCount: 1 });
      expect(await runWorker()).toMatchObject({ sent: 0, attempted: 0 });
      expect(mocks.sendMarketplaceGuestInvitationEmail).not.toHaveBeenCalled();
    });

    it.each(["sending", "pending"])("reclaims only an expired unclaimed lease (%s)", async (status) => {
      const { id, runWorker, summary } = await prepareSingleRecipientWorker();
      // Migration 0052 refreshes updated_at on every UPDATE. Seed the elapsed
      // state at INSERT so the real lease and provider guards stay active.
      const expired = await client.query(`
        insert into marketplace_quote_invitations (
          quote_request_id, profile_id, recipient_email, token_hash, opt_out_token_hash,
          dispatch_token, status, wave, contact_basis, expires_at, created_by_admin_user_id,
          provider_claimed_at, created_at, updated_at
        ) values (
          $1, $2, $3, $4, $4, gen_random_uuid(), $5, 1, 'manual_business_contact',
          now() + interval '1 day', 'system:test',
          case when $5 = 'pending' then now() - interval '6 minutes' end,
          now() - interval '6 minutes', now() - interval '6 minutes'
        ) returning id, dispatch_token
      `, [id, profileId, providerEmail, hashMarketplaceGuestToken("synthetic-expired-lease"), status]);
      expect(expired.rowCount).toBe(1);
      const ready = await summary();
      if (status === "pending") {
        expect(ready).toMatchObject({ wave1Count: 1, totalCount: 1 });
        expect(ready?.byProfile.get(profileId)).toMatchObject({ status, blocking: true });
        expect(await runWorker()).toMatchObject({ sent: 0, attempted: 0 });
        expect(mocks.sendMarketplaceGuestInvitationEmail).not.toHaveBeenCalled();
        return;
      }
      expect(ready).toMatchObject({ wave1Count: 0, totalCount: 0 });
      expect(ready?.byProfile.has(profileId)).toBe(false);

      mocks.sendMarketplaceGuestInvitationEmail.mockImplementationOnce(async () => {
        const claimed = await client.query(`
          select id from marketplace_quote_invitations
           where id = $1 and status = 'pending' and provider_claimed_at is not null
             and dispatch_token <> $2
        `, [expired.rows[0].id, expired.rows[0].dispatch_token]);
        expect(claimed.rowCount).toBe(1);
        expect((await summary())?.byProfile.get(profileId)).toMatchObject({ status: "pending", blocking: true });
        return { ok: true, providerMessageId: "recovered-invitation" };
      });
      expect(await runWorker()).toMatchObject({ sent: 1, wave1Sent: 1 });
      expect(await runWorker()).toMatchObject({ sent: 0, attempted: 0 });
      expect(mocks.sendMarketplaceGuestInvitationEmail).toHaveBeenCalledTimes(1);
      expect(mocks.sendMarketplaceGuestInvitationEmail.mock.calls[0][0].recipientEmail).toBe(providerEmail);
    });

    it("compares two companies' offers, selects exactly one and completes the winner's job and verified review", async () => {
      await seedEligibleProvider(secondProvider);
      expect(await pilotControl("pause")).toBe("paused");
      const stored = await storeSyntheticQuote();
      for (const provider of [primaryProvider, secondProvider]) {
        expect(await pilotControl("allow", {
          reference: stored.referenceId, profileId: provider.profileId,
          recipientEmail: provider.recipientEmail, confirmOwnerApproval: "yes",
        })).toBe("approved");
      }
      const approvals = await client.query(`
        select new_value from admin_audit_logs where action = 'marketplace.pilot_recipient_approved'
      `);
      expect(approvals.rows).toHaveLength(2);
      for (const provider of [primaryProvider, secondProvider]) {
        expect(approvals.rows).toContainEqual({ new_value: {
          reference_id: stored.referenceId, profile_id: provider.profileId, email: provider.recipientEmail,
        } });
      }
      expect(await pilotControl("resume")).toBe("resumed");

      const quoteRequestId = await mockWorkerMatch(stored.referenceId, [primaryProvider, secondProvider]);

      const worker = await processMarketplaceAutoWorker({
        baseUrl,
        targetReferenceIds: [stored.referenceId],
        batchSize: 1,
        deadlineMs: 20_000,
      });
      expect(worker).toMatchObject({ ok: true, scanned: 1, attempted: 1, sent: 2, wave1Sent: 2 });
      expect(mocks.sendMarketplaceGuestInvitationEmail).toHaveBeenCalledTimes(2);

      function invitationToken(recipientEmail: string) {
        const input = mocks.sendMarketplaceGuestInvitationEmail.mock.calls
          .map(([email]) => email)
          .find((email) => email.recipientEmail === recipientEmail);
        return tokenFromUrl(String(input?.replyUrl ?? ""), "/offert/svara/");
      }
      const guestToken = invitationToken(providerEmail);
      const secondGuestToken = invitationToken(secondProvider.recipientEmail);
      expect(guestToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(secondGuestToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(secondGuestToken).not.toBe(guestToken);

      const guestView = await getMarketplaceGuestQuoteView(guestToken);
      expect(guestView).toMatchObject({
        quoteReferenceId: stored.referenceId,
        companyName: "Integration Rör AB",
        status: "viewed",
      });

      const guestOffer = await submitMarketplaceGuestQuote({
        token: guestToken,
        priceKind: "fixed",
        amountMinor: 125000,
        availableDate: "2030-01-15",
        companyNote: "Vi kan utföra arbetet på önskat datum.",
      });
      expect(guestOffer).toMatchObject({ ok: true });

      const notify = await notifyMarketplaceCustomerOfferAvailableFromGuestToken({
        guestToken,
        baseUrl,
      });
      expect(notify).toEqual({ ok: true, code: "sent" });
      expect(mocks.sendMarketplaceCustomerComparisonEmail).toHaveBeenCalledTimes(1);

      const comparisonEmailInput = mocks.sendMarketplaceCustomerComparisonEmail.mock.calls[0]?.[0] as { comparisonUrl?: string } | undefined;
      const customerToken = tokenFromUrl(String(comparisonEmailInput?.comparisonUrl ?? ""), "/offert/jamfor/");
      expect(customerToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);

      expect(await submitMarketplaceGuestQuote({
        token: secondGuestToken,
        priceKind: "estimate",
        amountMinor: 165000,
        availableDate: "2030-01-17",
        companyNote: "Vi kan komma på torsdag.",
      })).toMatchObject({ ok: true });
      expect(await notifyMarketplaceCustomerOfferAvailableFromGuestToken({
        guestToken: secondGuestToken,
        baseUrl,
      })).toEqual({ ok: true, code: "already_sent" });
      expect(mocks.sendMarketplaceCustomerComparisonEmail).toHaveBeenCalledTimes(1);

      const comparisonBeforeSelection = await getMarketplaceCustomerComparison(customerToken);
      expect(comparisonBeforeSelection).toMatchObject({
        quoteReferenceId: stored.referenceId,
        quoteStatus: "answered",
      });
      const offers = comparisonBeforeSelection?.offers ?? [];
      expect(offers).toHaveLength(2);
      const winner = offers.find((offer) => offer.profileSlug === primaryProvider.slug);
      const other = offers.find((offer) => offer.profileSlug === secondProvider.slug);
      expect(winner).toMatchObject({
        companyName: primaryProvider.companyName, status: "submitted", priceKind: "fixed", amountMinor: 125000, providerEmail: "",
      });
      expect(other).toMatchObject({
        companyName: secondProvider.companyName, status: "submitted", priceKind: "estimate", amountMinor: 165000, providerEmail: "",
      });
      if (!winner || !other) throw new Error("Missing compared offer");
      const offerId = winner.id;
      const selected = await selectMarketplaceCustomerOffer(customerToken, offerId);
      expect(selected).toEqual({ ok: true, offerId });
      expect(await selectMarketplaceCustomerOffer(customerToken, other.id)).toEqual({ ok: false, code: "already_selected" });
      const booked = await getMarketplaceCustomerComparison(customerToken);
      expect(booked?.selectedOfferId).toBe(offerId);
      expect(booked?.offers.map(({ id, status, providerEmail }) => ({ id, status, providerEmail }))).toEqual(expect.arrayContaining([
        { id: offerId, status: "selected", providerEmail },
        { id: other.id, status: "rejected", providerEmail: "" },
      ]));
      expect(await getMarketplaceServiceJobForGuestToken(secondGuestToken)).toBeNull();

      expect(await pilotControl("cancel", { reference: stored.referenceId })).toBe("not_cancellable");
      const providerJob = await getMarketplaceServiceJobForGuestToken(guestToken);
      const customerJob = await getMarketplaceServiceJobForCustomerToken(customerToken);
      expect(providerJob).toMatchObject({ status: "accepted", amountMinor: 125000 });
      expect(customerJob?.id).toBe(providerJob?.id);
      const serviceJobId = String(providerJob?.id ?? "");
      expect(serviceJobId).toMatch(/^[0-9a-f-]{36}$/u);

      const blockedReviewInvitation = await deliverMarketplaceServiceJobReviewInvitation(serviceJobId);
      expect(blockedReviewInvitation).toEqual({ ok: false, code: "unavailable" });
      expect(mocks.sendVerifiedReviewInvitationEmail).not.toHaveBeenCalled();

      const started = await transitionMarketplaceServiceJobByGuestToken({
        token: guestToken,
        nextStatus: "in_progress",
      });
      expect(started).toMatchObject({ ok: true, job: { status: "in_progress" } });

      const completed = await transitionMarketplaceServiceJobByGuestToken({
        token: guestToken,
        nextStatus: "completed",
        completionSummary: "Röret byttes och installationen provtrycktes utan läckage.",
      });
      expect(completed).toMatchObject({ ok: true, job: { status: "completed" } });

      const reviewInvitation = await deliverMarketplaceServiceJobReviewInvitation(serviceJobId);
      expect(reviewInvitation).toMatchObject({ ok: true });
      if (
        !reviewInvitation.ok
        || !("reviewUrl" in reviewInvitation)
        || !reviewInvitation.reviewUrl
      ) {
        throw new Error("Verified review invitation was not delivered");
      }
      expect(mocks.sendVerifiedReviewInvitationEmail).toHaveBeenCalledTimes(1);
      const reviewUrl = reviewInvitation.reviewUrl;
      const reviewToken = tokenFromUrl(reviewUrl, "/review/marketplace/");
      const reviewTokenHash = hashVerifiedReviewToken(reviewToken);

      const reviewPreview = await getMarketplaceVerifiedReviewPreviewByHash(reviewTokenHash);
      expect(reviewPreview).toMatchObject({
        state: "valid",
        companyName: "Integration Rör AB",
        bookingId: serviceJobId,
      });

      const review = await submitMarketplaceVerifiedReviewByHash(reviewTokenHash, {
        reviewerName: "Anna Integration",
        rating: 5,
        message: "Mycket bra arbete och tydlig kommunikation.",
        consent: true,
        website: "",
        formStartedAt: Date.now() - 10_000,
      });
      expect(review).toMatchObject({ ok: true });

      const repeatedReview = await submitMarketplaceVerifiedReviewByHash(reviewTokenHash, {
        reviewerName: "Anna Integration",
        rating: 5,
        message: "Mycket bra arbete och tydlig kommunikation.",
        consent: true,
        website: "",
        formStartedAt: Date.now() - 10_000,
      });
      expect(repeatedReview).toEqual({ ok: false, code: "used" });

      const terminal = await client.query<{
        request_status: string;
        offer_status: string;
        invitation_status: string;
        job_status: string;
        review_count: number;
        verified_review_count: number;
        review_invitation_status: string;
      }>(`
        select
          request.status as request_status,
          offer.status as offer_status,
          invitation.status as invitation_status,
          job.status as job_status,
          (select count(*)::int from website_reviews review where review.marketplace_service_job_id = job.id) as review_count,
          (select count(*)::int from website_reviews review where review.marketplace_service_job_id = job.id and review.is_verified = true) as verified_review_count,
          review_invitation.status as review_invitation_status
        from quote_requests request
        join marketplace_quote_offers offer on offer.quote_request_id = request.id and offer.status = 'selected'
        join marketplace_quote_invitations invitation on invitation.id = offer.invitation_id
        join marketplace_service_jobs job on job.quote_request_id = request.id
        join website_review_invitations review_invitation on review_invitation.marketplace_service_job_id = job.id
        where request.id = $1
      `, [quoteRequestId]);
      expect(terminal.rows[0]).toMatchObject({
        request_status: "booked",
        offer_status: "selected",
        invitation_status: "responded",
        job_status: "completed",
        review_count: 1,
        verified_review_count: 1,
        review_invitation_status: "used",
      });
    }, 60_000);

    it("fails closed without cancelling for temporary authority-data failures", async () => {
      const cases: Array<{ suffix: string; token: string; mutate: () => Promise<unknown> }> = [
        {
          suffix: "two-workplaces",
          token: "w".repeat(40),
          mutate: () => client.query(
            "update company_directory_scb_enrichment set workplaces = $2::jsonb where profile_id = $1",
            [profileId, JSON.stringify([
              { visitingAddress: { addressLine: "Storgatan 1", postalCode: "15100", city: "Södertälje" }, municipality: "Södertälje" },
              { visitingAddress: { addressLine: "Storgatan 2", postalCode: "15100", city: "Södertälje" }, municipality: "Södertälje" },
            ])],
          ),
        },
        {
          suffix: "blank-postal",
          token: "b".repeat(40),
          mutate: () => client.query(
            "update company_directory_scb_enrichment set workplaces = $2::jsonb where profile_id = $1",
            [profileId, JSON.stringify([
              { visitingAddress: { addressLine: "Storgatan 1", postalCode: "", city: "Södertälje" }, municipality: "Södertälje" },
            ])],
          ),
        },
        {
          suffix: "stale-scb",
          token: "s".repeat(40),
          mutate: () => client.query(
            "update company_directory_scb_enrichment set last_synced_at = now() - interval '8 days' where profile_id = $1",
            [profileId],
          ),
        },
        {
          suffix: "profile-token",
          token: "p".repeat(40),
          mutate: () => client.query(
            "update company_directory_scb_enrichment set provenance = jsonb_set(provenance, '{comparisonSnapshot,profileUpdatedToken}', to_jsonb('mismatch'::text)) where profile_id = $1",
            [profileId],
          ),
        },
        {
          suffix: "malformed-procedures",
          token: "m".repeat(40),
          mutate: () => client.query(
            "update company_directory_official_facts set ongoing_procedures = '{\"malformed\":true}'::jsonb where profile_id = $1",
            [profileId],
          ),
        },
        {
          suffix: "unknown-advertising",
          token: "n".repeat(40),
          mutate: () => client.query(
            "update company_directory_official_facts set advertising_blocked = null where profile_id = $1",
            [profileId],
          ),
        },
      ];

      for (const authorityCase of cases) {
        const { invitationId, tokenHash } = await insertAuthorityRaceInvitation(authorityCase.token, authorityCase.suffix);
        await authorityCase.mutate();

        await expect(getMarketplaceGuestQuoteView(authorityCase.token)).resolves.toBeNull();

        const state = await client.query<{ status: string; token_hash: string }>(
          "select status, token_hash from marketplace_quote_invitations where id = $1",
          [invitationId],
        );
        expect(state.rows[0]).toMatchObject({ status: "sent", token_hash: tokenHash });

        const profileTokens = await client.query<{ updated_at: string; last_synced_at: string }>(
          "select updated_at::text, last_synced_at::text from company_directory_profiles where id = $1",
          [profileId],
        );
        const factsLastSynced = String(profileTokens.rows[0]?.last_synced_at ?? "");
        await client.query(
          "update company_directory_official_facts set advertising_blocked = false, ongoing_procedures = '[]'::jsonb, source_payload_hash = 'official-facts-hash', last_synced_at = $2::timestamptz where profile_id = $1",
          [profileId, factsLastSynced],
        );
        const factsTokens = await client.query<{ last_synced_at: string }>(
          "select last_synced_at::text from company_directory_official_facts where profile_id = $1",
          [profileId],
        );
        await client.query(
          "update company_directory_scb_enrichment set workplaces = $2::jsonb, conflicts = '[]'::jsonb, source_payload_hash = 'scb-hash', last_synced_at = now(), provenance = $3::jsonb where profile_id = $1",
          [
            profileId,
            JSON.stringify([{ visitingAddress: { addressLine: "Storgatan 1", postalCode: "15100", city: "Södertälje" }, municipality: "Södertälje" }]),
            JSON.stringify({ comparisonSnapshot: { profileUpdatedToken: String(profileTokens.rows[0]?.updated_at ?? ""), officialFactsLastSyncedToken: String(factsTokens.rows[0]?.last_synced_at ?? "") } }),
          ],
        );
      }
    }, 30_000);

    it("cancels a confirmed non-pilot workplace authority block", async () => {
      const token = "u".repeat(40);
      const { invitationId, tokenHash } = await insertAuthorityRaceInvitation(token, "non-pilot");
      await client.query(
        "update company_directory_scb_enrichment set workplaces = $2::jsonb where profile_id = $1",
        [profileId, JSON.stringify([
          { visitingAddress: { addressLine: "Kungsgatan 1", postalCode: "75320", city: "Uppsala" }, municipality: "Uppsala" },
        ])],
      );

      await expect(getMarketplaceGuestQuoteView(token)).resolves.toBeNull();

      const state = await client.query<{ status: string; token_hash: string }>(
        "select status, token_hash from marketplace_quote_invitations where id = $1",
        [invitationId],
      );
      expect(state.rows[0]?.status).toBe("cancelled");
      expect(state.rows[0]?.token_hash).not.toBe(tokenHash);
    });

    it("serializes an authority refresh before stale invitation cancellation", async () => {
      const token = "r".repeat(40);
      const { invitationId, tokenHash } = await insertAuthorityRaceInvitation(token, "refresh");
      await client.query(
        "update company_directory_official_facts set advertising_blocked = true where profile_id = $1",
        [profileId],
      );

      const refresher = new Client({ connectionString });
      await refresher.connect();
      try {
        await refresher.query("begin");
        await refresher.query(
          "update company_directory_official_facts set advertising_blocked = false where profile_id = $1",
          [profileId],
        );

        const viewPromise = getMarketplaceGuestQuoteView(token);
        const waiting = await Promise.race([
          viewPromise.then(() => "settled" as const),
          delay(200).then(() => "blocked" as const),
        ]);
        expect(waiting).toBe("blocked");

        await refresher.query("commit");
        await expect(viewPromise).resolves.toMatchObject({
          status: "viewed",
        });

        const state = await client.query<{ status: string; token_hash: string }>(
          "select status, token_hash from marketplace_quote_invitations where id = $1",
          [invitationId],
        );
        expect(state.rows[0]).toMatchObject({ status: "viewed", token_hash: tokenHash });
      } finally {
        await refresher.query("rollback").catch(() => undefined);
        await refresher.end();
      }
    }, 30_000);

    it("human-view fails closed without cancelling on temporary authority uncertainty", async () => {
      const token = "h".repeat(40);
      const { invitationId, tokenHash } = await insertAuthorityRaceInvitation(token, "human-temp");
      await client.query(
        "update company_directory_official_facts set advertising_blocked = null where profile_id = $1",
        [profileId],
      );

      await expect(getMarketplaceGuestHumanView(token)).resolves.toBeNull();

      const state = await client.query<{ status: string; token_hash: string }>(
        "select status, token_hash from marketplace_quote_invitations where id = $1",
        [invitationId],
      );
      expect(state.rows[0]).toMatchObject({ status: "sent", token_hash: tokenHash });
    });

    it("human-view cancels a confirmed non-pilot workplace and rotates token ownership", async () => {
      const token = "j".repeat(40);
      const { invitationId, tokenHash } = await insertAuthorityRaceInvitation(token, "human-non-pilot");
      await client.query(
        "update company_directory_scb_enrichment set workplaces = $2::jsonb where profile_id = $1",
        [profileId, JSON.stringify([
          { visitingAddress: { addressLine: "Kungsgatan 1", postalCode: "75320", city: "UPPSALA" }, municipality: "UPPSALA" },
        ])],
      );

      await expect(getMarketplaceGuestHumanView(token)).resolves.toBeNull();

      const state = await client.query<{ status: string; token_hash: string }>(
        "select status, token_hash from marketplace_quote_invitations where id = $1",
        [invitationId],
      );
      expect(state.rows[0]?.status).toBe("cancelled");
      expect(state.rows[0]?.token_hash).not.toBe(tokenHash);
    });

    it("human-view waits for locked authority refresh before deciding cancellation", async () => {
      const token = "k".repeat(40);
      const { invitationId, tokenHash } = await insertAuthorityRaceInvitation(token, "human-refresh");
      await client.query(
        "update company_directory_official_facts set advertising_blocked = true where profile_id = $1",
        [profileId],
      );

      const refresher = new Client({ connectionString });
      await refresher.connect();
      try {
        await refresher.query("begin");
        await refresher.query(
          "update company_directory_official_facts set advertising_blocked = false where profile_id = $1",
          [profileId],
        );

        const viewPromise = getMarketplaceGuestHumanView(token);
        const waiting = await Promise.race([
          viewPromise.then(() => "settled" as const),
          delay(200).then(() => "blocked" as const),
        ]);
        expect(waiting).toBe("blocked");

        await refresher.query("commit");
        await expect(viewPromise).resolves.toMatchObject({ status: "sent" });

        const state = await client.query<{ status: string; token_hash: string }>(
          "select status, token_hash from marketplace_quote_invitations where id = $1",
          [invitationId],
        );
        expect(state.rows[0]).toMatchObject({ status: "sent", token_hash: tokenHash });
      } finally {
        await refresher.query("rollback").catch(() => undefined);
        await refresher.end();
      }
    }, 30_000);

    it("serializes authority revocation before offer persistence", async () => {
      const token = "v".repeat(40);
      const { quoteRequestId } = await insertAuthorityRaceInvitation(token, "revoke");

      const revoker = new Client({ connectionString });
      await revoker.connect();
      try {
        await revoker.query("begin");
        await revoker.query(
          "update company_directory_official_facts set advertising_blocked = true where profile_id = $1",
          [profileId],
        );

        const offerPromise = submitMarketplaceGuestQuote({
          token,
          priceKind: "fixed",
          amountMinor: 125000,
          availableDate: "2030-01-15",
          companyNote: "Authority race regression",
        });
        const waiting = await Promise.race([
          offerPromise.then(() => "settled" as const),
          delay(200).then(() => "blocked" as const),
        ]);
        expect(waiting).toBe("blocked");

        await revoker.query("commit");
        await expect(offerPromise).resolves.toEqual({ ok: false, code: "closed" });

        const persisted = await client.query<{ count: number }>(
          "select count(*)::int as count from marketplace_quote_offers where quote_request_id = $1",
          [quoteRequestId],
        );
        expect(persisted.rows[0]?.count).toBe(0);
      } finally {
        await revoker.query("rollback").catch(() => undefined);
        await revoker.end();
      }
    }, 30_000);
  });
} else {
  describe.skip("Marketplace full loop PostgreSQL proof", () => {
    it("requires explicit PROFFERA_POSTGRES_INTEGRATION=1 opt-in", () => undefined);
  });
}
