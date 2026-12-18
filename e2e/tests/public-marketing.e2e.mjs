import { expect, test } from "@playwright/test";

test.describe("public marketplace smoke", () => {
  test("account deletion instructions use one brand suffix in both languages", async ({ page }) => {
    await page.goto("/radera-konto");
    await expect(page).toHaveTitle("Radera ditt konto | Proffera");

    await page.getByRole("article").getByRole("link", { name: "English", exact: true }).click();
    await expect(page).toHaveTitle("Delete your account | Proffera");
  });

  for (const [route, locale, label] of [
    ["/", "sv", "Hämta Android-appen på Google Play"],
    ["/en", "en", "Get the Android app on Google Play"],
  ]) {
    test(`offers the Swedish Google Play listing on ${route} outside the Android app`, async ({ page }) => {
      await page.goto(route);
      const link = page.getByRole("link", { name: label, exact: true });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", `https://play.google.com/store/apps/details?id=se.proffera.app&hl=${locale}&gl=SE`);
      await page.setViewportSize({ width: 390, height: 844 });
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport();

      await page.setExtraHTTPHeaders({ "X-Requested-With": "se.proffera.app" });
      await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(link).toHaveCount(0);
    });
  }

  for (const route of ["/", "/en", "/foretag/listad", "/en/companies"]) {
    test(`mobile search text remains at least 16px while typing on ${route}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(route);

      for (const [name, value] of [["service", "Elektriker"], ["address", "Testgatan 5"]]) {
        const input = page.locator(`form input[name="${name}"]`);
        await input.fill(value);
        await expect(input).toBeFocused();
        await expect(input).toHaveValue(value);
        // The rendered size matters even when a larger Tailwind utility is present.
        expect(await input.evaluate((element) => parseFloat(getComputedStyle(element).fontSize)))
          .toBeGreaterThanOrEqual(16);
      }
    });
  }

  test("homepage service and address labels and inputs align on desktop", async ({ page }) => {
    await page.goto("/");

    const serviceLabel = page.locator('form label:has(input[name="service"]) > span:first-child');
    const addressLabel = page.locator('form label:has(input[name="address"]) > span:first-child');
    const serviceInput = page.locator('form input[name="service"]');
    const addressInput = page.locator('form input[name="address"]');

    // Measure real rendered geometry rather than trusting a CSS source-text assertion.
    for (const width of [1440, 900]) {
      await page.setViewportSize({ width, height: 900 });
      const [sl, al, si, ai] = await Promise.all([
        serviceLabel.boundingBox(), addressLabel.boundingBox(),
        serviceInput.boundingBox(), addressInput.boundingBox(),
      ]);
      expect(sl && al && si && ai).toBeTruthy();
      expect(Math.abs(sl.y - al.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(si.y - ai.y)).toBeLessThanOrEqual(2);
    }

    // The existing responsive layout intentionally stacks the two inputs on phones.
    await page.setViewportSize({ width: 390, height: 844 });
    const service = await serviceInput.boundingBox();
    const address = await addressInput.boundingBox();
    expect(service && address).toBeTruthy();
    expect(address.y).toBeGreaterThan(service.y);
  });

  test("the responsive homepage keeps search controls and service destinations usable", async ({ page }) => {
    await page.goto("/");
    const form = page.locator("form").first();
    const radius = form.getByLabel("Sökradie");
    await expect(radius.locator("option")).toHaveCount(50);
    await radius.selectOption("37");
    await expect(radius).toHaveValue("37");
    const submit = form.getByRole("button", { name: "Sök företag" });
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(submit).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.locator("header summary").click();
    await expect(page.locator("header details nav")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("header details nav")).toBeHidden();
    const services = page.locator("#populara-tjanster a:has(img)");
    await expect(services).toHaveCount(6);
    await expect(services.last()).toHaveAttribute("href", "/foretag/listad?service=snickeri");
    await services.last().click();
    await expect(page.locator('input[name="service"]')).toHaveValue(/snicker/i);
  });

  test("Swedish root offers service plus private-location discovery without a city lookup", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 59.329323, longitude: 18.068581 });
    const response = await page.goto("/");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "Vad behöver du hjälp med?" })).toBeVisible();
    await expect(page.getByText("Hitta företag, boka tid eller få offerter – gratis.")).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: "Populära tjänster" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Elektriker/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "För företag" }).first()).toBeVisible();
    await expect(page.getByLabel("Din adress")).toBeVisible();
    await expect(page.getByLabel("Sökradie")).toHaveValue("10");

    await page.getByLabel("Tjänst").fill("VVS & rörmokare");
    await page.getByRole("button", { name: "Nära mig" }).click();
    await expect(page).toHaveURL(/\/foretag\/listad\?/);
    await expect(page.getByRole("heading", { level: 1, name: "Hitta rätt företag för jobbet" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Byt till engelska" })).toBeVisible();
    await expect(page.getByText("Företag som matchar")).toBeVisible();

    const url = new URL(page.url());
    expect(url.searchParams.get("service")).toBe("VVS & rörmokare");
    expect(url.searchParams.get("nearby")).toBe("1");
    expect(url.searchParams.get("radius")).toBe("10");
    expect(url.searchParams.has("location")).toBe(false);
    expect(url.searchParams.has("latitude")).toBe(false);
    expect(url.searchParams.has("longitude")).toBe(false);

    const profileResponse = await page.goto("/foretag/listad/e2e-standalone-profile-that-does-not-exist");
    expect(profileResponse?.status()).toBe(404);
  });

  test("service-only links and malformed addresses do not start a country-wide query", async ({ page }) => {
    await page.goto("/foretag/listad?service=Elektriker");
    await expect(page.getByLabel("Tjänst")).toHaveValue("Elektriker");
    await expect(page.getByText("Företag som matchar")).toHaveCount(0);
    await page.getByLabel("Din adress").fill("STOCKHOLM");
    await page.getByRole("button", { name: "Sök företag", exact: true }).click();
    await expect(page.locator('p[role="status"]')).toContainText("Ange en fullständig adress");
    const url = new URL(page.url());
    expect(url.searchParams.has("location")).toBe(false);
    expect(url.searchParams.has("nearby")).toBe(false);
  });

  test("English root supports localized service search with the same private coordinate boundary", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 59.329323, longitude: 18.068581 });
    const response = await page.goto("/en");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "What do you need help with?" })).toBeVisible();
    await expect(page.getByText("Find businesses, book an appointment or request quotes – free.")).toBeVisible();
    await expect(page.getByLabel("Your address")).toBeVisible();
    await page.getByLabel("Service").fill("Hairdresser");
    await page.getByRole("button", { name: "Near me" }).click();
    await expect(page).toHaveURL(/\/en\/companies\?/);
    await expect(page.getByRole("heading", { level: 1, name: "Find the right company for the job" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Switch to Swedish" })).toBeVisible();
    const url = new URL(page.url());
    expect(url.searchParams.get("service")).toBe("frisor");
    expect(url.searchParams.get("radius")).toBe("10");
    expect(url.searchParams.get("nearby")).toBe("1");
    expect(url.searchParams.has("location")).toBe(false);
  });

  test("Swedish business route renders the marketplace-aware workspace proposition", async ({ page }) => {
    const response = await page.goto("/for-foretag");
    expect(response?.ok()).toBeTruthy();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Få kunder från marknadsplatsen. Hantera resten i din arbetsyta.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Starta gratis i 14 dagar" }).first()).toBeVisible();
  });

  test("English business route renders the matching workspace proposition", async ({ page }) => {
    const response = await page.goto("/en/for-business");
    expect(response?.ok()).toBeTruthy();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Win customers from the marketplace. Manage the rest in your workspace.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Start free 14-day trial" }).first()).toBeVisible();
  });
});
