import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireSuperAdmin: vi.fn(),
  geocodeDirectoryProviderPointsFromAdmin: vi.fn(),
  revalidatePath: vi.fn(),
  cookies: vi.fn(),
  redirect: vi.fn(),
  cookieSet: vi.fn(),
  getSql: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
}));
vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
}));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));
vi.mock("@/lib/admin-authorization", () => ({
  requireSuperAdmin: mocks.requireSuperAdmin,
}));
vi.mock("@/lib/company-directory-geocoding", () => ({
  DIRECTORY_PROVIDER_GEOCODING_MAX_BATCH: 100,
  geocodeDirectoryProviderPointsFromAdmin: mocks.geocodeDirectoryProviderPointsFromAdmin,
}));
vi.mock("@/lib/db/server", () => ({ getSql: mocks.getSql }));

import {
  geocodeDirectoryProviderPointsAction,
  saveAutomaticDirectoryGeocodingSettingsAction,
  searchDirectoryNearbyAction,
} from "@/app/admin/foretag/directory/search-preview/actions";
import { ADMIN_DIRECTORY_NEARBY_COOKIE } from "@/app/admin/foretag/directory/search-preview/search-behavior";

describe("admin directory Nearby server action", () => {
  beforeEach(() => {
    mocks.requireSuperAdmin.mockReset();
    mocks.geocodeDirectoryProviderPointsFromAdmin.mockReset();
    mocks.revalidatePath.mockReset();
    mocks.cookies.mockReset();
    mocks.redirect.mockReset();
    mocks.cookieSet.mockReset();
    mocks.getSql.mockReset();

    mocks.requireSuperAdmin.mockResolvedValue(undefined);
    mocks.cookies.mockResolvedValue({ set: mocks.cookieSet });
    mocks.redirect.mockImplementation(() => {
      throw new Error("NEXT_REDIRECT");
    });
  });

  it("checks administrator authorization before accessing settings storage", async () => {
    mocks.requireSuperAdmin.mockRejectedValueOnce(new Error("forbidden"));
    await expect(saveAutomaticDirectoryGeocodingSettingsAction(new FormData())).rejects.toThrow("forbidden");
    expect(mocks.getSql).not.toHaveBeenCalled();
  });

  it.each([["41", "90"], ["20", "44"], ["1.5", "90"], ["20", "121"]])(
    "rejects an invalid automatic geocoding limit (%s, %s)", async (batchSize, durationSeconds) => {
      const formData = new FormData();
      formData.set("batchSize", batchSize);
      formData.set("durationSeconds", durationSeconds);

      await expect(saveAutomaticDirectoryGeocodingSettingsAction(formData)).rejects.toThrow("NEXT_REDIRECT");
      expect(mocks.getSql).not.toHaveBeenCalled();
      expect(mocks.redirect).toHaveBeenCalledWith(expect.stringContaining("geocodingSettings=invalid"));
    },
  );

  it("writes the saved limits and admin audit in one statement without running geocoding", async () => {
    mocks.requireSuperAdmin.mockResolvedValueOnce({ userId: "super-admin-id" });
    const sql = vi.fn().mockResolvedValue([]);
    mocks.getSql.mockReturnValue(sql);
    const formData = new FormData();
    formData.set("batchSize", "30");
    formData.set("durationSeconds", "90");

    await expect(saveAutomaticDirectoryGeocodingSettingsAction(formData)).rejects.toThrow("NEXT_REDIRECT");
    expect(sql).toHaveBeenCalledTimes(1);
    const [query, ...values] = sql.mock.calls[0];
    expect(query.join("?")).toContain("insert into company_directory_geocoding_settings");
    expect(query.join("?")).toContain("insert into admin_audit_logs");
    expect(values).toEqual([30, 90, "super-admin-id"]);
    expect(mocks.geocodeDirectoryProviderPointsFromAdmin).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith(expect.stringContaining("geocodingSettings=saved"));
  });

  it("reports a failed settings save when the database connection is unavailable", async () => {
    mocks.requireSuperAdmin.mockResolvedValueOnce({ userId: "super-admin-id" });
    mocks.getSql.mockReturnValue(null);
    const formData = new FormData();
    formData.set("batchSize", "30");
    formData.set("durationSeconds", "90");

    await expect(saveAutomaticDirectoryGeocodingSettingsAction(formData)).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.getSql).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("geocodingSettings=failed"));
  });

  it("reports a failed settings save when the database rejects the write", async () => {
    mocks.requireSuperAdmin.mockResolvedValueOnce({ userId: "super-admin-id" });
    const sql = vi.fn().mockRejectedValue(new Error("settings write failed"));
    mocks.getSql.mockReturnValue(sql);
    const formData = new FormData();
    formData.set("batchSize", "30");
    formData.set("durationSeconds", "90");

    await expect(saveAutomaticDirectoryGeocodingSettingsAction(formData)).rejects.toThrow("NEXT_REDIRECT");
    expect(sql).toHaveBeenCalledTimes(1);
    expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("geocodingSettings=failed"));
  });

  it("limits the provider geocoding action to three companies per explicit run", async () => {
    mocks.geocodeDirectoryProviderPointsFromAdmin.mockResolvedValue({
      attempted: 3,
      geocoded: 1,
      noMatch: 2,
      errors: 0,
      remaining: 16,
      needsReview: 2,
    });

    await expect(geocodeDirectoryProviderPointsAction()).rejects.toThrow("NEXT_REDIRECT");

    expect(mocks.geocodeDirectoryProviderPointsFromAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.geocodeDirectoryProviderPointsFromAdmin).toHaveBeenCalledWith(100);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/admin/foretag/directory/search-preview",
    );
    expect(mocks.redirect).toHaveBeenCalledWith(expect.stringContaining("attempted=3"));
  });

  it("expires the previously scoped Nearby cookie when submitted coordinates are invalid", async () => {
    const formData = new FormData();
    formData.set("service", "Elektriker");
    formData.set("radius", "25");
    formData.set("nearbyCoordinates", "91,17.6253");

    await expect(searchDirectoryNearbyAction(formData)).rejects.toThrow("NEXT_REDIRECT");

    expect(mocks.requireSuperAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.cookieSet).toHaveBeenCalledTimes(1);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      ADMIN_DIRECTORY_NEARBY_COOKIE,
      "",
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        maxAge: 0,
        path: "/admin/foretag/directory/search-preview",
      }),
    );
  });

  it("stores a valid Nearby position briefly and redirects without exposing coordinates", async () => {
    const formData = new FormData();
    formData.set("service", "Elektriker");
    formData.set("radius", "50");
    formData.set("nearbyCoordinates", "59.1955,17.6253");

    await expect(searchDirectoryNearbyAction(formData)).rejects.toThrow("NEXT_REDIRECT");

    expect(mocks.requireSuperAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      ADMIN_DIRECTORY_NEARBY_COOKIE,
      "59.195500,17.625300",
      expect.objectContaining({
        httpOnly: true,
        sameSite: "lax",
        maxAge: 300,
        path: "/admin/foretag/directory/search-preview",
      }),
    );

    const destination = String(mocks.redirect.mock.calls[0]?.[0] ?? "");
    expect(destination).toContain("nearby=1");
    expect(destination).toContain("service=Elektriker");
    expect(destination).toContain("radius=50");
    expect(destination).not.toContain("latitude");
    expect(destination).not.toContain("longitude");
    expect(destination).not.toContain("59.195500");
    expect(destination).not.toContain("17.625300");
  });
});
