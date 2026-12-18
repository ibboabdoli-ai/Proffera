import { expect, test } from "@playwright/test";

test.describe("on-demand private location search", () => {
  test("mobile menu, category links and nearby results keep the public search design", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 59.329323, longitude: 18.068581 });
    await page.goto("/");
    const header = page.locator("header");
    const menu = header.locator("details nav");
    const submit = page.getByRole("button", { name: "Sök företag", exact: true });
    const checkBrand = async () => {
      await expect(header.locator("svg").first()).toBeVisible();
      await expect(header).toHaveCSS("color", "rgb(255, 255, 255)");
      await expect(submit).toHaveCSS("background-color", "rgb(7, 30, 46)");
      await expect(page.locator("select[name=radius]")).toHaveValue("10");
      await expect(page.locator("h1 em")).toHaveCSS("color", "rgb(247, 206, 125)");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    };
    await checkBrand();
    await header.locator("summary").click();
    await expect(menu.getByText("Hitta företag")).toHaveCSS("color", "rgb(7, 30, 46)");
    await expect(menu.getByText("Om oss")).toHaveCSS("-webkit-text-fill-color", "rgb(7, 30, 46)");
    await expect(menu.getByText("För företag")).toHaveCSS("color", "rgb(255, 255, 255)");
    await page.keyboard.press("Escape");
    await page.locator('#populara-tjanster a[href*="service=flytthjalp"]').click();
    await expect(page).toHaveURL(/service=flytthjalp/);
    await checkBrand();
    await expect(page.getByLabel("Tjänst")).toHaveValue("Flytthjälp");
    await page.getByLabel("Tjänst").fill("Flytt & transport");
    await page.getByRole("button", { name: "Nära mig" }).click();
    await expect(page).toHaveURL(/nearby=1/);
    await expect(page.getByLabel("Tjänst")).toHaveValue("Flytt & transport");
    await expect(page.getByText("Företag som matchar")).toBeVisible();
    await checkBrand();
  });

  test("retries transient geolocation error, searches 10 km by default and protects coordinates", async ({ page }) => {
    await page.addInitScript(() => {
      let attempts = 0;
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition(success, error) {
            attempts += 1;
            if (attempts === 1) {
              error({ code: 3, PERMISSION_DENIED: 1 });
              return;
            }
            success({ coords: { latitude: 59.329323, longitude: 18.068581 } });
          },
        },
      });
    });
    await page.goto("/");
    await page.getByLabel("Tjänst").fill("VVS & rörmokare");
    await page.getByRole("button", { name: "Nära mig" }).click();
    await expect(page).toHaveURL(/\/foretag\/listad\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get("service")).toBe("VVS & rörmokare");
    expect(url.searchParams.get("nearby")).toBe("1");
    expect(url.searchParams.get("radius")).toBe("10");
    expect(url.searchParams.has("latitude")).toBe(false);
    expect(url.searchParams.has("longitude")).toBe(false);
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name === "proffera_public_directory_nearby_sv")?.httpOnly).toBe(true);
    expect(cookies.find((c) => c.name === "proffera_public_directory_nearby_en")?.httpOnly).toBe(true);

    await page.goto("/en/companies?service=plumber&nearby=1&radius=10");
    await expect(page.getByLabel("Your address")).toBeEmpty();
    await expect(page.getByRole("button", { name: "Near me" })).toBeEnabled();
  });

  test("does not query all of Sweden when the short-lived location cookie is missing", async ({ page, context }) => {
    await context.clearCookies();
    await page.goto("/foretag/listad?service=elektriker&nearby=1&radius=50");
    await expect(page.getByText(/Positionen saknas eller har gått ut/)).toBeVisible();
    await expect(page.getByLabel("Din adress")).toBeEmpty();
    await expect(page.getByText("Företag som matchar")).toHaveCount(0);
  });

  test("shows service and address validation without doing a broad search", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Nära mig" }).click();
    await expect(page.locator('p[role="status"]')).toContainText("Välj vilken tjänst");
    await page.getByLabel("Tjänst").fill("Elektriker");
    await page.getByRole("button", { name: "Sök företag", exact: true }).click();
    await expect(page.locator('p[role="status"]')).toContainText("Ange en adress");
    expect(new URL(page.url()).pathname).toBe("/");
  });

  test("preserves typed address if device permission is denied", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition(_success, error) { error({ code: 1, PERMISSION_DENIED: 1 }); },
        },
      });
    });
    await page.goto("/");
    await page.getByLabel("Tjänst").fill("Elektriker");
    await page.getByLabel("Din adress").fill("Storgatan 5, 151 72 Södertälje");
    await page.getByRole("button", { name: "Nära mig" }).click();
    await expect(page.locator('p[role="status"]')).toContainText("Platsåtkomst är blockerad");
    await expect(page.getByLabel("Din adress")).toHaveValue("Storgatan 5, 151 72 Södertälje");
    expect(new URL(page.url()).pathname).toBe("/");
  });

  test.describe("mobile address fallback", () => {
    test.use({ viewport: { width: 375, height: 812 }, userAgent: "Mozilla/5.0 (iPhone) Instagram" });

    for (const [code, message] of [
      [2, "Din position kunde inte fastställas"],
      [3, "Det tog för lång tid"],
      [null, "Din webbläsare stöder inte platsdelning"],
    ]) {
      test("offers manual entry when " + message, async ({ page }) => {
        await page.addInitScript((code) => {
          window.attempts = 0;
          Object.defineProperty(navigator, "geolocation", {
            configurable: true,
            value: code === null ? undefined : {
              getCurrentPosition(_success, error) {
                window.attempts += 1;
                error({ code });
              },
            },
          });
        }, code);
        await page.goto("/");
        await page.getByLabel("Tjänst").fill("Flytt & transport");
        await page.getByRole("button", { name: "Nära mig" }).click();
        const status = page.locator('p[role="status"]');
        await expect(status).toContainText(message);
        await expect(status).toContainText("Safari");
        expect(await page.evaluate(() => window.attempts)).toBe(code === null ? 0 : 2);
        await page.getByRole("button", { name: "Ange adress manuellt" }).click();
        const address = page.getByLabel("Din adress");
        await expect(address).toBeFocused();
        await expect(address).toBeEmpty();
        await address.fill("123 45");
        await page.getByRole("button", { name: "Sök företag", exact: true }).click();
        await expect(status).toContainText("Ange en fullständig adress");
        await expect(page.getByLabel("Tjänst")).toHaveValue("Flytt & transport");
        await expect(page.locator('select[name="radius"]')).toHaveValue("10");
      });
    }

    test("manual edits supersede a late geolocation callback", async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "geolocation", {
          configurable: true,
          value: { getCurrentPosition(success) { window.sendPosition = success; } },
        });
      });
      await page.goto("/en");
      await page.getByLabel("Service").fill("Moving help");
      await page.getByRole("button", { name: "Near me" }).click();
      await page.getByLabel("Your address").fill("Testgatan 1, 123 45 Teststad");
      await page.evaluate(() => window.sendPosition({ coords: { latitude: 59, longitude: 18 } }));
      await expect(page.getByRole("button", { name: "Find businesses", exact: true })).toBeEnabled();
      await expect(page.locator('p[role="status"]')).toHaveCount(0);
      await expect(page.getByLabel("Your address")).toHaveValue("Testgatan 1, 123 45 Teststad");
    });
  });
});
