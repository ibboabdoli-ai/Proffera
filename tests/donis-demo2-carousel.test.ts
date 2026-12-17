import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const demo = "src/app/demo/donis-trattoria2";
const read = (file: string) => readFileSync(file, "utf8");

describe("Doni’s Demo 2 carousel", () => {
  it("only enables the extra section from the Demo 2 page, not the dashboard preview", () => {
    expect(read(`${demo}/page.tsx`)).toContain("images={images} showDishCarousel");
    expect(read(`${demo}/demo-interactions.tsx`)).toContain("showDishCarousel = false");
    expect(read("src/app/dashboard/restaurang/forhandsgranska/page.tsx")).not.toContain("showDishCarousel");
  });
  it("renders above the existing cards using the same displayed menu and image URLs", () => {
    const source = read(`${demo}/demo-interactions.tsx`);
    expect(source).toContain("!dish.hidden && !dish.archived");
    expect(source).toContain("!category.hidden && dishesByCategory(category.id).length > 0");
    const markup = source.slice(source.indexOf("{showDishCarousel &&"), source.indexOf("{categories.length > 0 ? ("));
    expect(markup).toContain("categories.flatMap");
    expect(markup).toContain("dishesByCategory(category.id)");
    expect(markup).toContain("displayImages[dish.image.id]");
    expect(source).toContain("activeDishes.map");
  });
});
