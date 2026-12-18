import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DonisTrattoriaLuxuryExperience } from "../src/app/demo/donis-trattoria2/demo-interactions";
import { projectPublicRestaurantSite } from "../src/lib/restaurant-site-public";
import {
  emptyRestaurantSite,
  restaurantSiteSchema,
  type RestaurantSite,
} from "../src/lib/restaurant-site-schema";

const europe = "7f630992-bc8f-44f7-8ba3-79b3a5db6000";
const other = "ff5c5b83-2f53-4a14-85b9-a5b1ca19d9ea";
const alt = { sv: "Foto", en: "Photo" };

function fixture(): RestaurantSite {
  return {
    ...emptyRestaurantSite,
    categories: [
      { id: europe, name: { sv: "Ny rubrik", en: "Renamed" }, sortOrder: 0, hidden: false },
      { id: other, name: { sv: "Europa", en: "Europe" }, sortOrder: 1, hidden: false },
    ],
    dishes: Array.from({ length: 8 }, (_, i) => ({
      id: `3adbe89c-f4da-4337-92bd-00000000000${i}`,
      categoryId: i === 7 ? other : europe,
      name: `Rätt ${i}`,
      nameEn: `Dish ${i}`,
      description: { sv: `Beskrivning ${i}`, en: `Description ${i}` },
      image: { id: `ca14d927-7a82-4463-8db6-00000000000${i}`, alt },
      priceOre: null,
      sortOrder: i,
      hidden: false,
      archived: false,
    })),
  };
}

function render(site: RestaurantSite | null, initialLang: "sv" | "en" = "sv") {
  const images = Object.fromEntries(
    site?.dishes.flatMap(({ image, carouselImage }) =>
      [image, carouselImage].flatMap((photo) => photo ? [[photo.id, `/gallery/${photo.id}`]] : []),
    ) ?? [],
  );
  const html = renderToStaticMarkup(createElement(DonisTrattoriaLuxuryExperience, {
    site: site && projectPublicRestaurantSite(site), initialLang, images,
  }));
  const sections = html.split("</section>");
  const carousel = sections.find((part) => part.includes("data-tone=")) ?? "";
  const cards = sections.find((part) => part.includes('id="meny"'))!;
  return { html, sections, carousel, cards };
}

describe("Doni’s rotating menu", () => {
  it("places one carousel immediately after the hero and leaves the menu anchor and cards alone", () => {
    const site = fixture();
    const { html, sections, carousel, cards } = render(site);
    expect(sections[0]).toContain('id="top"');
    expect(sections[0]).toContain('href="#meny"');
    expect(sections[1]).toBe(carousel);
    expect(html.match(/data-tone=/g)).toHaveLength(1);
    expect(cards).toBe(render({ ...site, showRotatingMenu: false }).cards);
  });

  it("uses the owner category ID, localized content and exact card URL by default", () => {
    const site = fixture();
    for (const lang of ["sv", "en"] as const) {
      const { carousel, cards } = render(site, lang);
      const dish = site.dishes[0];
      expect(carousel).toContain(lang === "sv" ? "01 av 07" : "01 of 07");
      expect(carousel.match(/data-position=/g)).toHaveLength(3);
      for (const part of [carousel, cards]) {
        expect(part).toContain(lang === "sv" ? dish.name : dish.nameEn);
        expect(part).toContain(dish.description[lang]);
        expect(part).toContain(`src="/gallery/${dish.image!.id}"`);
      }
      expect(cards.match(/<article/g)).toHaveLength(7);
    }
  });

  it("keeps the overhead plate tied to the dish ID and overrides only that plate", () => {
    const site = fixture();
    const dish = site.dishes[0];
    dish.id = "7f630992-bc8f-44f7-8ba3-79b3a5db6002";
    const plate = "/donis-plates/dish-2.webp";
    const { carousel, cards } = render(site);
    expect(carousel).toContain(plate);
    expect(cards).not.toContain("/donis-plates/");
    expect(cards).toContain(`/gallery/${dish.image!.id}`);

    dish.carouselImage = { id: "443d4388-8f0c-45cb-9a66-7b0fa80170a9", alt };
    const saved = restaurantSiteSchema.parse(JSON.parse(JSON.stringify(site)));
    const { carousel: custom, cards: normal } = render(saved);
    expect(custom).toContain(`/gallery/${dish.carouselImage.id}`);
    expect(custom).not.toContain(plate);
    expect(normal).toEqual(cards);
    saved.dishes[0].carouselImage = null;
    expect(render(saved).carousel).toContain(plate);
  });

  it("keeps a hidden dish's rotating photo out of the public gallery", () => {
    const site = fixture();
    const photo = { id: "c9787531-4ce0-4bfc-a10a-7baf7dd15949", alt };
    site.dishes[0].carouselImage = photo;
    site.dishes[0].hidden = true;
    site.media.gallery = [{ ...photo, sortOrder: 0, kind: "food" }];
    expect(JSON.stringify(projectPublicRestaurantSite(site))).not.toContain(photo.id);
  });

  it("derives country choices from edited names and preserves names without a prefix", () => {
    const site = fixture();
    site.dishes[0].name = "SVERIGE – Ny rätt";
    site.dishes[0].nameEn = "SWEDEN – Renamed dish";
    const sv = render(site).carousel;
    const en = render(site, "en").carousel;
    expect(sv).toContain(">Sverige</button>");
    expect(sv).toContain(">Ny rätt</h4>");
    expect(en).toContain(">Sweden</button>");
    expect(en).toContain(">Renamed dish</h4>");
    expect(en).toContain(">Dish 1</button>");
    expect(en.match(/aria-current="true"/g)).toHaveLength(1);
    expect(en).not.toContain("Dish 7");
  });

  it("round-trips an explicit off setting without hiding the menu", () => {
    const saved = restaurantSiteSchema.parse({ ...fixture(), showRotatingMenu: false });
    const published = restaurantSiteSchema.parse(JSON.parse(JSON.stringify(saved)));
    expect(published.showRotatingMenu).toBe(false);
    expect(render(published).carousel).toBe("");
    expect(render(published).cards.match(/<article/g)).toHaveLength(7);
    expect(render({ ...published, showRotatingMenu: true }).carousel).toContain("Upptäck menyn");
  });

  it("excludes hidden, archived and removed dishes, hidden categories and fallback content", () => {
    const site = fixture();
    site.dishes[0].hidden = true;
    site.dishes[1].archived = true;
    site.dishes.splice(2, 1);
    const carousel = render(site).carousel;
    expect(carousel).toContain("01 av 04");
    expect(carousel).toContain("Rätt 3");
    site.categories[0].hidden = true;
    expect(render(site).carousel).toBe("");
    expect(render(null).carousel).toBe("");
  });
});
