import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelMarketplacePilotRequest } from "@/features/admin/marketplace-pilot-cancellation";
import type { QuoteRequestStatusSql } from "@/features/admin/quote-request-status";
const RUN = process.env.PROFFERA_POSTGRES_INTEGRATION === "1";
const docker = (args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const tokenHash = (seed: string) => createHash("sha256").update(seed).digest("hex");
const migrationFiles = [
  "20260820_0049_marketplace_guest_quotes.sql",
  "20260820_0050_marketplace_guest_dispatch_claim.sql",
  "20260820_0051_marketplace_guest_runtime_eligibility.sql",
  "20260821_0052_marketplace_guest_final_hardening.sql",
  "20260821_0054_marketplace_guest_status_validation.sql",
  "20260821_0055_marketplace_guest_opt_out_history.sql",
  "20260823_0066_production_schema_ledger.sql",
  "20261201_0079_marketplace_pilot_controls.sql",
] as const;

if (RUN) {
  describe.sequential("Marketplace pilot containment in PostgreSQL", () => {
    let containerName = "";
    let db: Client;
    let connectionString = "";

    function sqlTag(client: Client): QuoteRequestStatusSql {
      return (async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const parameters: unknown[] = [];
        let query = strings[0] ?? "";
        for (let index = 0; index < values.length; index += 1) {
          parameters.push(values[index]);
          query += `$${parameters.length}${strings[index + 1] ?? ""}`;
        }
        return (await client.query(query, parameters)).rows;
      }) as QuoteRequestStatusSql;
    }

    async function createQuote() {
      const id = randomUUID();
      await db.query(`
        insert into quote_requests (
          id, category, service_type, city, postal_code, description,
          preferred_date, contact_name, contact_email, contact_phone,
          consent_accepted, status, reference_id
        ) values ($1, 'vvs', 'Rörmokare', 'Södertälje', '15100',
          'Synthetic pilot request', '', 'Synthetic Customer',
          'customer@example.test', '0700000000', true, 'submitted', $2)
      `, [id, `PRO-TEST-${id.replace(/-/g, "").slice(0, 8).toUpperCase()}`]);
      return id;
    }

    async function createProfile() {
      const id = randomUUID();
      await db.query(`
        insert into company_directory_profiles (
          id, organization_number, organization_kind, legal_name, display_name,
          is_active, category_slug, city, municipality, public_slug,
          publication_status, quality_score, privacy_blocked, auto_public_eligible
        ) values ($1, $2, 'juridical_person', 'Synthetic AB', 'Synthetic AB',
          true, 'vvs', 'Södertälje', 'Södertälje', $3,
          'published', 95, false, true)
      `, [id, id.replace(/-/g, "").slice(0, 10), `synthetic-${id}`]);
      return id;
    }

    async function invite(quoteId: string, profileId: string, email: string, status = "sending") {
      return db.query<{ id: string; token_hash: string }>(`
        insert into marketplace_quote_invitations (
          quote_request_id, profile_id, recipient_email, token_hash,
          opt_out_token_hash, dispatch_token, status, wave, match_score,
          match_reasons, contact_basis, expires_at, created_by_admin_user_id
        ) values ($1, $2, $3, $4, $4, $5, $6, 1, 90, '[]'::jsonb,
          'manual_business_contact', now() + interval '1 day', 'synthetic-admin')
        returning id::text, token_hash
      `, [quoteId, profileId, email, tokenHash(randomUUID()), randomUUID(), status]);
    }

    beforeAll(async () => {
      containerName = `proffera-pilot-${process.pid}-${Date.now()}`;
      docker(["run", "--rm", "-d", "--name", containerName,
        "-e", "POSTGRES_PASSWORD=postgres", "-e", "POSTGRES_USER=postgres",
        "-e", "POSTGRES_DB=proffera_test", "-p", "127.0.0.1::5432", "postgis/postgis:16-3.5-alpine"]);
      const port = docker(["port", containerName, "5432/tcp"]).match(/:(\d+)$/)?.[1];
      if (!port) throw new Error("PostgreSQL test port missing");
      connectionString = `postgres://postgres:postgres@127.0.0.1:${port}/proffera_test`;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const probe = new Client({ connectionString });
        try {
          await probe.connect();
          await probe.query("select 1");
          await probe.end();
          break;
        } catch {
          await probe.end().catch(() => undefined);
          if (attempt === 79) throw new Error("PostgreSQL test container not ready");
          await delay(500);
        }
      }
      db = new Client({ connectionString });
      await db.connect();
      await db.query(readFileSync(join(process.cwd(), "tests/fixtures/marketplace-guest-production-baseline.sql"), "utf8"));
      for (const file of migrationFiles) {
        await db.query(readFileSync(join(process.cwd(), "db/migrations", file), "utf8"));
      }
      // The audit table is an existing application prerequisite outside this
      // focused Marketplace migration graph.
      await db.query(`create table admin_audit_logs (
        id uuid primary key default gen_random_uuid(), admin_user_id text not null,
        action text not null, reason text not null, previous_value jsonb,
        new_value jsonb, created_at timestamptz not null default now()
      )`);
    }, 180_000);

    beforeEach(async () => {
      await db.query(`truncate table marketplace_quote_offers, marketplace_quote_invitations,
        marketplace_quote_recipient_allowlist, quote_requests, company_directory_profiles,
        workspaces, admin_audit_logs cascade`);
      await db.query("update marketplace_outreach_control set paused = false, changed_by = 'test'");
    });

    afterAll(async () => {
      await db?.end().catch(() => undefined);
      if (containerName) {
        try { docker(["stop", containerName]); } catch { /* Container may never have started. */ }
      }
    });

    it("holds every new request submitted during pause and blocks outreach after resume", async () => {
      const existing = await createQuote();
      const profile = await createProfile();
      await db.query("update marketplace_outreach_control set paused = true");
      const held = await createQuote();
      const heldScope = await db.query("select marketplace_outreach_scope from quote_requests where id = $1", [held]);
      expect(heldScope.rows[0]?.marketplace_outreach_scope).toBe("held");
      await expect(invite(existing, profile, "approved@example.se")).rejects.toThrow(/marketplace_outreach_paused/);
      await db.query("update marketplace_outreach_control set paused = false");
      await expect(invite(held, profile, "approved@example.se")).rejects.toThrow(/marketplace_quote_held/);
      await expect(invite(existing, profile, "approved@example.se")).resolves.toHaveProperty("rowCount", 1);
    });

    it("permits only the approved profile and exact email on both reservation and provider claim", async () => {
      await db.query("update marketplace_outreach_control set paused = true");
      const quote = await createQuote();
      const approvedProfile = await createProfile();
      const otherProfile = await createProfile();
      await db.query(`insert into marketplace_quote_recipient_allowlist
        (quote_request_id, profile_id, email_normalized, approved_by_admin_user_id)
        values ($1, $2, 'approved@example.se', 'synthetic-owner')`, [quote, approvedProfile]);
      await db.query("update quote_requests set marketplace_outreach_scope = 'allowlist' where id = $1", [quote]);
      await db.query("update marketplace_outreach_control set paused = false");
      await expect(invite(quote, otherProfile, "approved@example.se")).rejects.toThrow(/marketplace_recipient_not_allowlisted/);
      await expect(invite(quote, approvedProfile, "other@example.se")).rejects.toThrow(/marketplace_recipient_not_allowlisted/);
      const invitation = await invite(quote, approvedProfile, "approved@example.se");
      expect(invitation.rowCount).toBe(1);
      await db.query("update marketplace_outreach_control set paused = true");
      await expect(db.query("update marketplace_quote_invitations set status = 'pending' where id = $1", [invitation.rows[0]?.id]))
        .rejects.toThrow(/marketplace_outreach_paused/);
      await db.query("update marketplace_outreach_control set paused = false");
      await db.query("update marketplace_quote_invitations set status = 'pending' where id = $1", [invitation.rows[0]?.id]);
      await expect(db.query("update marketplace_quote_invitations set profile_id = $1 where id = $2", [otherProfile, invitation.rows[0]?.id]))
        .rejects.toThrow(/marketplace_recipient_not_allowlisted/);
    });

    it("cancels open invitations, rotates access credentials and makes pilot cancellation terminal", async () => {
      await db.query("update marketplace_outreach_control set paused = true");
      const quote = await createQuote();
      const profile = await createProfile();
      await db.query(`insert into marketplace_quote_recipient_allowlist
        (quote_request_id, profile_id, email_normalized, approved_by_admin_user_id)
        values ($1, $2, 'approved@example.se', 'synthetic-owner')`, [quote, profile]);
      await db.query("update quote_requests set marketplace_outreach_scope = 'allowlist' where id = $1", [quote]);
      await db.query("update marketplace_outreach_control set paused = false");
      const invitation = await invite(quote, profile, "approved@example.se");
      const id = invitation.rows[0]?.id;
      const oldHash = invitation.rows[0]?.token_hash;
      const first = await cancelMarketplacePilotRequest({
        sql: sqlTag(db), requestId: quote, adminUserId: "synthetic-owner",
      });
      expect(first.revokedCount).toBe(1);
      const closed = await db.query(`select status, token_hash, opt_out_token_hash
        from marketplace_quote_invitations where id = $1`, [id]);
      expect(closed.rows[0]?.status).toBe("cancelled");
      expect(closed.rows[0]?.token_hash).not.toBe(oldHash);
      expect(closed.rows[0]?.opt_out_token_hash).toBe(oldHash);
      const retry = await cancelMarketplacePilotRequest({
        sql: sqlTag(db), requestId: quote, adminUserId: "synthetic-owner",
      });
      expect(retry.revokedCount).toBe(0);
      await expect(db.query("update quote_requests set status = 'submitted' where id = $1", [quote]))
        .rejects.toThrow(/marketplace_pilot_cancel_terminal/);
    });

    it("preserves an ordinary request and its invitation on a stale cancellation attempt", async () => {
      await db.query("update marketplace_outreach_control set paused = true");
      const quote = await createQuote();
      await db.query("update quote_requests set marketplace_outreach_scope = 'normal' where id = $1", [quote]);
      await db.query("update marketplace_outreach_control set paused = false");
      const invitation = await invite(quote, await createProfile(), "unused@example.test");
      await expect(cancelMarketplacePilotRequest({
        sql: sqlTag(db), requestId: quote, adminUserId: "synthetic-owner",
      })).rejects.toThrow("marketplace_pilot_cancellation_not_persisted");
      const state = await db.query(`
        select request.status, invitation.token_hash
          from quote_requests request join marketplace_quote_invitations invitation on invitation.quote_request_id = request.id
         where request.id = $1
      `, [quote]);
      expect(state.rows).toEqual([{ status: "submitted", token_hash: invitation.rows[0]?.token_hash }]);
    });

    it("commits quote closure while an offer path holds its invitation row", async () => {
      await db.query("update marketplace_outreach_control set paused = true");
      const quote = await createQuote();
      const profile = await createProfile();
      await db.query(`insert into marketplace_quote_recipient_allowlist
        (quote_request_id, profile_id, email_normalized, approved_by_admin_user_id)
        values ($1, $2, 'approved@example.se', 'synthetic-owner')`, [quote, profile]);
      await db.query("update quote_requests set marketplace_outreach_scope = 'allowlist' where id = $1", [quote]);
      await db.query("update marketplace_outreach_control set paused = false");
      const invitation = await invite(quote, profile, "approved@example.se");
      const competing = new Client({ connectionString });
      await competing.connect();
      try {
        await competing.query("begin");
        await competing.query("select id from marketplace_quote_invitations where id = $1 for update", [invitation.rows[0]?.id]);
        // A provider offer also holds its invitation before it locks the quote.
        // The quote closure must be able to commit without waiting for that row.
        await db.query("set lock_timeout = '2s'");
        await db.query("update quote_requests set status = 'cancelled' where id = $1", [quote]);
        const status = await db.query("select status from quote_requests where id = $1", [quote]);
        expect(status.rows[0]?.status).toBe("cancelled");
        await competing.query("commit");
        const revoked = await cancelMarketplacePilotRequest({
          sql: sqlTag(db), requestId: quote, adminUserId: "synthetic-owner",
        });
        expect(revoked.revokedCount).toBe(1);
      } finally {
        await competing.query("rollback").catch(() => undefined);
        await competing.end();
        await db.query("set lock_timeout = default");
      }
    });
  });
} else {
  describe.skip("Marketplace pilot containment in PostgreSQL", () => {
    it("requires explicit PROFFERA_POSTGRES_INTEGRATION=1 opt-in", () => undefined);
  });
}
