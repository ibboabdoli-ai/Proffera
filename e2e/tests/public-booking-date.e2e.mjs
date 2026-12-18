import { expect, test } from "@playwright/test";

const bookingSlug = process.env.E2E_BOOKING_SLUG ?? "";

test("default public booking keeps a date in week two and can return to week one", async ({ page }) => {
  test.skip(!bookingSlug, "Requires an isolated E2E_BOOKING_SLUG with a default booking form.");

  await page.goto(`/boka/${encodeURIComponent(bookingSlug)}`);
  const form = page.locator('form[data-booking-form="default"]');
  test.skip(await page.locator('form[data-booking-form="guided"]').isVisible(), "Salon uses a weekly calendar.");
  await form.locator('select[name="service_id"]').selectOption({ index: 1 });
  const date = form.locator('input[type="date"]');
  await expect(date).toBeEnabled();
  const today = await date.getAttribute("min");
  const day = (offset) => {
    const value = new Date(`${today}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + offset);
    return value.toISOString().slice(0, 10);
  };
  const maximum = await date.getAttribute("max");
  test.skip(maximum && maximum < day(7), "The fixture service must allow booking at least seven days ahead.");

  for (const offset of [6, 7, 2]) {
    const selected = day(offset);
    await date.fill(selected);
    await date.press("Tab");
    await expect(date).toHaveValue(selected);
    const startsAt = form.locator('input[name="starts_at"]');
    await expect(startsAt).toHaveValue("");
    const time = form.locator("select[aria-label]");
    if (await time.isEnabled()) {
      const [slot] = await time.selectOption({ index: 1 });
      await expect(startsAt).toHaveValue(`${selected}T${slot}`);
    }
  }
});
