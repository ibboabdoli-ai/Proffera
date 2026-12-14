import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/cron/company-directory-discovery-ingest/route";

const db = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/server", () => ({ getSql: () => db }));

const valid = {
  sourceUrl: "https://vardefulla-datamangder.bolagsverket.se/scb/scb_bulkfil.zip",
  provider: "scb_hvd_bulk",
  fingerprint: "a".repeat(64),
  discoveredCount: 11,
  acceptedCount: 1,
  offset: 0,
  final: true,
  candidates: [{ organizationNumber: "5561234567", primarySniCode: "81210" }],
};

function post(changes: Record<string, unknown> = {}) {
  return POST(new Request("https://example.test/ingest", {
    method: "POST",
    headers: { authorization: "Bearer test" },
    body: JSON.stringify({ ...valid, ...changes }),
  }));
}

describe("SCB discovery receipts", () => {
  beforeEach(() => {
    db.mockReset();
    vi.stubEnv("CRON_SECRET", "test");
    vi.stubEnv("COMPANY_DIRECTORY_SYNC_ENABLED", "true");
    vi.stubEnv("COMPANY_DIRECTORY_DISCOVERY_MODE", "automatic");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    { candidates: [] }, { acceptedCount: 0 }, { acceptedCount: 2 },
    { discoveredCount: 0 }, { offset: 2 }, { final: false },
    { candidates: [{ organizationNumber: "invalid" }] },
    { candidates: [{ ...valid.candidates[0], organizationNumber: "org5561234567" }] },
    { candidates: [{ ...valid.candidates[0], primarySniCode: "81x210" }] },
    { candidates: [{ ...valid.candidates[0], primarySniCode: "62010" }] },
    { candidates: [...valid.candidates, ...valid.candidates], acceptedCount: 2 },
    { sourceUrl: "https://bolagsverket.se/other.zip" },
  ])("rejects malformed or incomplete input before writing %j", async (changes) => {
    expect((await post(changes)).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
  });

  it("counts valid existing companies even when none require new verification", async () => {
    db.mockResolvedValueOnce([]).mockResolvedValueOnce([{ changed: 0 }]);
    expect(await (await post()).json()).toMatchObject({
      ok: true, received: 1, queued: 0, accepted: 0, acceptedTotal: 1, changed: 0, final: true,
    });
  });

  it("does not acknowledge an out-of-order final batch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    db.mockResolvedValue([]);
    const response = await post({ offset: 1, acceptedCount: 2 });
    expect(response.ok).toBe(false);
    expect((await response.json()).ok).toBe(false);
  });
});
