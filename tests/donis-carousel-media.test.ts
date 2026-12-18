import { beforeEach, describe, expect, it, vi } from "vitest";
import RestaurantAdminPage from "@/app/dashboard/restaurang/page";
import { EUROPE_CATEGORY_ID } from "@/lib/donis-rotating-menu";
import {
  getRestaurantImageUrls,
  publishRestaurantDraft,
  saveRestaurantDraft,
} from "@/lib/restaurant-site-db";
import { getDashboardImageUrlsById } from "@/lib/website-gallery-db";
import { emptyRestaurantSite, type RestaurantSite } from "@/lib/restaurant-site-schema";

const { sql, workspaceId, canManage } = vi.hoisted(() => ({
  canManage: vi.fn(),
  sql: Object.assign(vi.fn(), { transaction: vi.fn() }),
  workspaceId: "a323eb77-ef0d-433a-a9ad-3ab22287f8fe",
}));
vi.mock("@/lib/db/server", () => ({ getSql: () => sql }));
vi.mock("@/lib/workspace-access", () => ({
  getUserWorkspaceAccess: async () => ({ ok: true, workspaceId }),
  canManageWorkspaceSettings: canManage,
}));

const alt = { sv: "Tallrik", en: "Plate" };
const photo = { id: "da1827dd-bb10-46e7-866c-58dd775448be", alt };
const url = "/fixtures/plate.webp";
const draft: RestaurantSite = {
  ...emptyRestaurantSite,
  categories: [{ id: EUROPE_CATEGORY_ID, name: alt, sortOrder: 0, hidden: false }],
  dishes: [{
    id: "a53bfa12-46b4-4b3f-bad0-c7522a2daa4c",
    categoryId: EUROPE_CATEGORY_ID, name: "Test", description: alt, priceOre: null,
    image: null, carouselImage: photo, hidden: false, archived: false, sortOrder: 0,
  }],
};

describe("Doni’s carousel-only media", () => {
  beforeEach(() => {
    sql.mockReset();
    canManage.mockReset().mockReturnValue(true);
    sql.transaction.mockImplementation((run) => Promise.all(run(sql)));
  });

  it("loads a saved plate outside the first 200 items only for the rotating picker", async () => {
    sql.mockResolvedValueOnce([{ draft, draft_revision: 1 }])
      .mockResolvedValueOnce(Array.from({ length: 200 }, (_, i) => ({
        id: String(i), public_url: "/recent/" + i, media_type: "image", alt_text: "Test",
      })))
      .mockResolvedValueOnce([{ id: photo.id, public_url: url }]);
    const { props } = await RestaurantAdminPage();
    expect(props.extraPlates).toEqual([{ ...photo, url }]);
    expect(props.images).not.toContainEqual(expect.objectContaining({ id: photo.id }));
    expect(sql.mock.calls[2].slice(1)).toEqual([workspaceId, [photo.id]]);
    const query = sql.mock.calls[2][0].join("?");
    expect(query).toContain("workspace_id=?::uuid");
    expect(query).toContain("media_type='image'");
  });

  it("omits a saved plate when its image is no longer available", async () => {
    sql.mockResolvedValueOnce([{ draft, draft_revision: 1 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const { props } = await RestaurantAdminPage();
    expect(props.extraPlates).toEqual([]);
    expect(props.initial.draft.dishes[0].carouselImage).toEqual(photo);
    expect(sql.mock.calls[2].slice(1)).toEqual([workspaceId, [photo.id]]);
  });

  it("does not query selected media without dashboard permission", async () => {
    canManage.mockReturnValue(false);
    expect(await getDashboardImageUrlsById([photo.id])).toEqual({});
    expect(sql).not.toHaveBeenCalled();
  });

  it("includes the independent plate in save, publish and URL resolution", async () => {
    sql.mockResolvedValueOnce([]) // advisory lock
      .mockResolvedValueOnce([{ media_count: 1, draft_revision: 1 }])
      .mockResolvedValueOnce([{ draft }])
      .mockResolvedValueOnce([{ id: photo.id }])
      .mockResolvedValueOnce([{ published_revision: 1 }])
      .mockResolvedValueOnce([{ id: photo.id, public_url: url }]);
    expect(await saveRestaurantDraft(draft, 0)).toEqual({ ok: true, revision: 1 });
    expect(sql.mock.calls[1].slice(1, 3)).toEqual([workspaceId, [photo.id]]);
    expect(await publishRestaurantDraft(1)).toEqual({ ok: true, revision: 1 });
    expect(sql.mock.calls[3].slice(1)).toEqual([workspaceId, [photo.id]]);
    expect(await getRestaurantImageUrls(draft)).toEqual({ [photo.id]: url });
    expect(sql.mock.calls[5]).toContainEqual([photo.id]);
  });

  it("rejects an image outside the editing workspace on save", async () => {
    sql.mockResolvedValueOnce([]).mockResolvedValueOnce([{ media_count: 0, draft_revision: null }]);
    expect(await saveRestaurantDraft(draft, 0)).toMatchObject({
      ok: false, error: "En bild eller version är ogiltig.",
    });
    expect(sql.mock.calls[1].slice(1, 3)).toEqual([workspaceId, [photo.id]]);
  });

  it("rechecks a removed image before writing the publication", async () => {
    sql.mockResolvedValueOnce([{ draft }]).mockResolvedValueOnce([]);
    expect(await publishRestaurantDraft(1)).toMatchObject({
      ok: false, error: "En bild finns inte längre i mediabiblioteket.",
    });
    expect(sql).toHaveBeenCalledTimes(2);
    expect(sql.mock.calls[1].slice(1)).toEqual([workspaceId, [photo.id]]);
  });
});
