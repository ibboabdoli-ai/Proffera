import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSql: vi.fn(),
  submitCore: vi.fn(),
  buildView: vi.fn(),
  hashToken: vi.fn(),
  readCurrentAuthority: vi.fn(),
  validToken: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));
vi.mock("@/lib/marketplace-guest-quote", () => ({
  buildMarketplaceGuestQuoteView: mocks.buildView,
  hashMarketplaceGuestToken: mocks.hashToken,
  readCurrentInvitationAuthorityState: mocks.readCurrentAuthority,
  submitMarketplaceGuestQuote: mocks.submitCore,
}));
vi.mock("@/lib/marketplace-guest-opt-out-core", () => ({
  isValidMarketplaceGuestToken: mocks.validToken,
}));

import {
  getMarketplaceGuestQuoteView,
  submitMarketplaceGuestQuote,
} from "@/lib/marketplace-guest-quote-human-view";

function queryText(call: unknown[] | undefined) {
  const strings = call?.[0] as readonly string[] | undefined;
  return (strings ?? []).join(" ? ").replace(/\s+/g, " ").trim();
}

function transactionalSqlResponses(...responses: unknown[][]) {
  let index = 0;
  const sql = vi.fn(async () => responses[index++] ?? []) as ReturnType<typeof vi.fn> & {
    transaction: ReturnType<typeof vi.fn>;
  };
  sql.transaction = vi.fn(async (callback: (txn: typeof sql) => Promise<unknown[]>[]) => (
    Promise.all(callback(sql))
  ));
  return sql;
}

function guestRow(overrides: Record<string, unknown> = {}) {
  return {
    invitation_id: "11111111-1111-4111-8111-111111111111",
    status: "sent",
    expires_at: "2099-01-01T00:00:00.000Z",
    recipient_suppressed: false,
    quote_status: "submitted",
    offer_status: null,
    has_current_authority: true,
    has_hard_block: false,
    display_name: "Rör AB",
    public_slug: "ror-ab",
    reference_id: "PF-1234",
    category: "VVS",
    service_type: "VVS / Rörmokare",
    city: "Södertälje",
    postal_code: "151 00",
    customer_address_line1: "Storgatan 1",
    description: "Behöver hjälp.",
    contact_name: "Anna Andersson",
    contact_email: "anna@example.se",
    contact_phone: "0701234567",
    preferred_date: "2026-08-25",
    price_kind: null,
    ...overrides,
  };
}

describe("marketplace guest human-view tracking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validToken.mockReturnValue(true);
    mocks.hashToken.mockReturnValue("token-hash");
    mocks.readCurrentAuthority.mockResolvedValue({
      status: "sent",
      recipient_suppressed: false,
      has_current_authority: true,
    });
    mocks.buildView.mockImplementation((row: Record<string, unknown>) => ({
      status: String(row.status),
    }));
  });

  it("does not transition sent -> viewed when a guest page is fetched", async () => {
    const sql = vi.fn(async () => [guestRow()]);
    mocks.getSql.mockReturnValue(sql);

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view?.status).toBe("sent");
    expect(view?.customerContact).toBeNull();
    expect(sql).toHaveBeenCalledTimes(1);
    expect(queryText(sql.mock.calls[0])).toContain("where i.token_hash =");
    expect(sql.mock.calls.some((call) => queryText(call).includes("set status = 'viewed'"))).toBe(false);
  });

  it.each(["stale SCB data", "snapshot-token mismatch", "unknown advertising status"])(
    "fails closed without reconciliation locks for temporary authority uncertainty: %s",
    async () => {
      const sql = transactionalSqlResponses([
        guestRow({ has_current_authority: false, has_hard_block: false }),
      ]);
      mocks.getSql.mockReturnValue(sql);

      await expect(getMarketplaceGuestQuoteView("a".repeat(40))).resolves.toBeNull();

      expect(sql.transaction).not.toHaveBeenCalled();
      expect(sql).toHaveBeenCalledTimes(1);
      const lookup = queryText(sql.mock.calls[0]);
      expect(lookup).toContain("as has_hard_block");
      expect(lookup).toContain("authority_facts.advertising_blocked is true");
      expect(lookup).toContain("and not (");
    },
  );

  it("revokes an active guest link only when a hard authority block is confirmed", async () => {
    const sql = transactionalSqlResponses(
      [guestRow({ has_current_authority: false, has_hard_block: true })],
      [],
      [],
      [],
      [{ id: "11111111-1111-4111-8111-111111111111" }],
    );
    mocks.getSql.mockReturnValue(sql);

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view).toBeNull();
    expect(sql.transaction).toHaveBeenCalledTimes(1);
    expect(sql).toHaveBeenCalledTimes(5);
    expect(queryText(sql.mock.calls[0])).toContain("authority_scb.last_synced_at >= now() - interval '7 days'");
    expect(queryText(sql.mock.calls[1])).toContain("for update of profile");
    expect(queryText(sql.mock.calls[2])).toContain("for update of facts");
    expect(queryText(sql.mock.calls[3])).toContain("for update of scb");
    expect(queryText(sql.mock.calls[4])).toContain("set status = 'cancelled'");
    expect(queryText(sql.mock.calls[4])).toContain("token_hash = encode(digest");
    expect(queryText(sql.mock.calls[4])).toContain("and exists");
    expect(queryText(sql.mock.calls[4])).toContain("authority_facts.advertising_blocked is true");
    expect(queryText(sql.mock.calls[4])).toContain("authority_scb.last_synced_at >= now() - interval '7 days'");
  });

  it("keeps the human guest view when authority is restored before locked cancellation", async () => {
    const sql = transactionalSqlResponses(
      [guestRow({ has_current_authority: false, has_hard_block: true })],
      [],
      [],
      [],
      [],
    );
    mocks.getSql.mockReturnValue(sql);
    mocks.readCurrentAuthority.mockResolvedValue({
      status: "sent",
      recipient_suppressed: false,
      has_current_authority: true,
    });

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view?.status).toBe("sent");
    expect(view?.customerContact).toBeNull();
    expect(sql.transaction).toHaveBeenCalledTimes(1);
    expect(queryText(sql.mock.calls[4])).toContain("returning invitation.id::text");
    expect(mocks.readCurrentAuthority).toHaveBeenCalledWith(
      sql,
      "11111111-1111-4111-8111-111111111111",
      "token-hash",
    );
  });

  it("does not render an old guest token after a concurrent resend rotated token ownership", async () => {
    const sql = transactionalSqlResponses(
      [guestRow({ status: "delivery_failed", has_current_authority: false, has_hard_block: true })],
      [],
      [],
      [],
      [],
    );
    mocks.getSql.mockReturnValue(sql);
    mocks.readCurrentAuthority.mockResolvedValue(null);

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view).toBeNull();
    expect(sql.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.readCurrentAuthority).toHaveBeenCalledWith(
      sql,
      "11111111-1111-4111-8111-111111111111",
      "token-hash",
    );
  });

  it("does not render a stale guest view when invitation state changed during authority reconciliation", async () => {
    const sql = transactionalSqlResponses(
      [guestRow({ has_current_authority: false, has_hard_block: true })],
      [],
      [],
      [],
      [],
    );
    mocks.getSql.mockReturnValue(sql);
    mocks.readCurrentAuthority.mockResolvedValue({
      status: "suppressed",
      recipient_suppressed: true,
      has_current_authority: true,
    });

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view).toBeNull();
    expect(sql.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.readCurrentAuthority).toHaveBeenCalledTimes(1);
  });

  it("unlocks customer contact only for the selected winner after the request closes", async () => {
    const sql = vi.fn(async () => [guestRow({
      status: "responded",
      quote_status: "booked",
      offer_status: "selected",
      price_kind: "fixed",
    })]);
    mocks.getSql.mockReturnValue(sql);

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view?.customerContact).toEqual({
      name: "Anna Andersson",
      email: "anna@example.se",
      phone: "0701234567",
      addressLine1: "Storgatan 1",
      city: "Södertälje",
      postalCode: "151 00",
    });
    const query = queryText(sql.mock.calls[0]);
    expect(query).toContain("o.status as offer_status");
    expect(query).toContain("q.customer_address_line1");
    expect(query).not.toContain("customer_verified_latitude");
    expect(query).not.toContain("customer_verified_longitude");
    expect(query).not.toContain("customer_location_verification_reference");
  });

  it("keeps a non-winning provider link closed after another offer is selected", async () => {
    const sql = vi.fn(async () => [guestRow({
      status: "responded",
      quote_status: "booked",
      offer_status: "rejected",
      price_kind: "fixed",
    })]);
    mocks.getSql.mockReturnValue(sql);

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view).toBeNull();
    expect(sql).toHaveBeenCalledTimes(1);
  });

  it("closes a selected winner link as soon as the quote is cancelled", async () => {
    const sql = vi.fn(async () => [guestRow({
      status: "responded",
      quote_status: "cancelled",
      offer_status: "selected",
      price_kind: "fixed",
    })]);
    mocks.getSql.mockReturnValue(sql);

    await expect(getMarketplaceGuestQuoteView("a".repeat(40))).resolves.toBeNull();
  });

  it("does not expose winner contact after the winner token expires", async () => {
    const sql = vi.fn(async () => [guestRow({
      status: "responded",
      quote_status: "booked",
      offer_status: "selected",
      expires_at: "2020-01-01T00:00:00.000Z",
      price_kind: "fixed",
    })]);
    mocks.getSql.mockReturnValue(sql);

    const view = await getMarketplaceGuestQuoteView("a".repeat(40));

    expect(view).toBeNull();
    expect(sql).toHaveBeenCalledTimes(1);
  });

  it("backfills viewed_at only after a successful human response", async () => {
    const sql = vi.fn(async () => []);
    mocks.getSql.mockReturnValue(sql);
    mocks.submitCore.mockResolvedValue({ ok: true, offerId: "offer-1" });

    const result = await submitMarketplaceGuestQuote({
      token: "b".repeat(40),
      priceKind: "fixed",
      amountMinor: 180000,
      availableDate: "2026-08-29",
      companyNote: "Test",
    });

    expect(result).toEqual({ ok: true, offerId: "offer-1" });
    expect(sql).toHaveBeenCalledTimes(1);
    const update = queryText(sql.mock.calls[0]);
    expect(update).toContain("viewed_at = coalesce(viewed_at, now())");
    expect(update).toContain("status = 'responded'");
  });

  it("does not write view analytics when the response fails", async () => {
    const sql = vi.fn(async () => []);
    mocks.getSql.mockReturnValue(sql);
    mocks.submitCore.mockResolvedValue({ ok: false, code: "closed" });

    const result = await submitMarketplaceGuestQuote({
      token: "c".repeat(40),
      priceKind: "fixed",
      amountMinor: 180000,
      availableDate: "2026-08-29",
      companyNote: "Test",
    });

    expect(result).toEqual({ ok: false, code: "closed" });
    expect(sql).not.toHaveBeenCalled();
  });
});
