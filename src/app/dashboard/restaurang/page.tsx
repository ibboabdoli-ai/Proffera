import { redirect } from "next/navigation";

import {
  DONIS_LUXURY_FALLBACK_IMAGES,
  DONIS_LUXURY_FALLBACK_SITE,
} from "@/lib/donis-luxury-fallback";
import { getRestaurantAdmin } from "@/lib/restaurant-site-db";
import { getDashboardGalleryItems, getDashboardImageUrlsById } from "@/lib/website-gallery-db";
import {
  canManageWorkspaceSettings,
  getUserWorkspaceAccess,
} from "@/lib/workspace-access";
import { RestaurantEditor } from "./restaurant-editor";

export const dynamic = "force-dynamic";

export default async function RestaurantAdminPage() {
  const access = await getUserWorkspaceAccess();
  if (!access.ok || !canManageWorkspaceSettings(access)) redirect("/dashboard");
  const site = await getRestaurantAdmin();
  if (!site) {
    return (
      <main className="mx-auto max-w-3xl p-4 sm:p-6">
        <section className="rounded-2xl border border-[#d9cfc1] bg-[#f8f3ea] p-5 text-[#221d19] shadow-sm sm:p-7">
          <div className="flex flex-wrap items-center gap-4">
            <span
              aria-hidden="true"
              className="h-14 w-28 shrink-0 rounded-xl bg-[#f6ead6]"
              style={{
                backgroundImage: "url('/donis-logo.png')",
                backgroundPosition: "center",
                backgroundRepeat: "no-repeat",
                backgroundSize: "84% auto",
              }}
            />
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-[#8a493a]">
                Doni’s Trattoria
              </p>
              <h1 className="mt-1 font-serif text-3xl">Restaurang</h1>
            </div>
          </div>
          <p className="mt-5 max-w-2xl text-sm leading-6 text-[#665b50]">
            Ingen restaurangwebbplats är kopplad till den här arbetsytan. Kontakta
            Proffera för att koppla ägarens arbetsyta.
          </p>
          <a
            href="/demo/donis-trattoria2"
            target="_blank"
            rel="noopener noreferrer"
            className="mt-5 inline-flex min-h-11 items-center rounded-lg border border-[#ab9d8b] bg-white px-4 text-sm font-semibold text-[#342a23]"
          >
            Öppna restaurangens webbplats ↗
          </a>
        </section>
      </main>
    );
  }
  const images = (await getDashboardGalleryItems()).filter(
    (item) => item.mediaType === "image",
  );
  const referenceMedia = [
    DONIS_LUXURY_FALLBACK_SITE.media.hero,
    DONIS_LUXURY_FALLBACK_SITE.media.owner,
    DONIS_LUXURY_FALLBACK_SITE.media.family,
    ...DONIS_LUXURY_FALLBACK_SITE.media.gallery,
    ...DONIS_LUXURY_FALLBACK_SITE.dishes.map((dish) => dish.image),
  ].filter((item): item is NonNullable<typeof item> => Boolean(item));

  const referenceItems = [
    ...new Map(
      referenceMedia
        .map((item) => ({
          id: item.id,
          url: DONIS_LUXURY_FALLBACK_IMAGES[item.id],
          alt: item.alt,
        }))
        .filter((item) => Boolean(item.url))
        .map((item) => [item.id, item] as const),
    ).values(),
  ];

  // The gallery is capped at 200. Keep saved plates selectable without
  // expanding the gallery or the other photo pickers.
  const listed = new Set([...referenceItems, ...images].map((item) => item.id));
  const missing = new Map(
    site.draft.dishes.flatMap(({ carouselImage }) =>
      carouselImage && !listed.has(carouselImage.id)
        ? [[carouselImage.id, carouselImage.alt] as const]
        : [],
    ),
  );
  const missingGalleryIds = Array.from(missing.keys()).filter(
    (id) => !DONIS_LUXURY_FALLBACK_IMAGES[id],
  );
  const urls = await getDashboardImageUrlsById(missingGalleryIds);
  const extraPlates = Array.from(missing).flatMap(([id, alt]) => {
    const url = DONIS_LUXURY_FALLBACK_IMAGES[id] || urls[id];
    return url ? [{ id, alt, url }] : [];
  });

  const referenceHeroImage = DONIS_LUXURY_FALLBACK_SITE.media.hero
    ? DONIS_LUXURY_FALLBACK_IMAGES[DONIS_LUXURY_FALLBACK_SITE.media.hero.id]
    : undefined;
  const referenceGalleryImages = DONIS_LUXURY_FALLBACK_SITE.media.gallery
    .map((item) => DONIS_LUXURY_FALLBACK_IMAGES[item.id])
    .filter((url): url is string => Boolean(url));
  return (
    <RestaurantEditor
      initial={site}
      extraPlates={extraPlates}
      images={[
        ...referenceItems,
        ...images
          .filter((item) => !referenceItems.some((ref) => ref.id === item.id))
          .map(({ id, publicUrl, altText }) => ({
            id,
            url: publicUrl,
            alt: { sv: altText, en: altText },
          })),
      ]}
      referenceHeroImage={referenceHeroImage}
      referenceGalleryImages={referenceGalleryImages}
    />
  );
}
