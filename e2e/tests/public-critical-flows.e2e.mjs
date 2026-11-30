import { expect, test } from "@playwright/test";

const quoteLanguageDraftKey = "proffera:quote-request:language-draft:v1";

async function fillRequiredSmartDetails(page) {
  const groups = page.locator("fieldset");
  const count = await groups.count();
  const snapshot = [];

  for (let index = 0; index < count; index += 1) {
    const group = groups.nth(index);
    const radios = group.getByRole("radio");
    if (await radios.count()) {
      const radio = radios.first();
      await radio.check();
      snapshot.push({ type: "radio", value: await radio.getAttribute("value") });
      continue;
    }

    const input = group.locator("input").first();
    const type = await input.getAttribute("type");
    const value = type === "number" ? "1" : "Test details";
    await input.fill(value);
    snapshot.push({ type: "input", value });
  }

  return snapshot;
}

async function expectSmartDetails(page, snapshot) {
  const groups = page.locator("fieldset");
  await expect(groups).toHaveCount(snapshot.length);

  for (let index = 0; index < snapshot.length; index += 1) {
    const item = snapshot[index];
    const group = groups.nth(index);
    if (item.type === "radio") {
      await expect(group.getByRole("radio", { checked: true })).toHaveValue(item.value ?? "");
    } else {
      await expect(group.locator("input").first()).toHaveValue(item.value ?? "");
    }
  }
}

async function advanceQuoteToLocation(page, { path, nextLabel, step2Text, step3Text }) {
  const response = await page.goto(path);
  expect(response?.ok()).toBeTruthy();

  await page.locator("#category").selectOption({ index: 1 });
  await expect(page.locator("#serviceType")).toBeEnabled();
  await page.locator("#serviceType").selectOption({ index: 1 });
  await page.getByRole("button", { name: nextLabel }).click();

  await expect(page.getByText(step2Text)).toBeVisible();
  const smartDetails = await fillRequiredSmartDetails(page);
  await page.getByRole("button", { name: nextLabel }).click();
  await expect(page.getByText(step3Text)).toBeVisible();
  return smartDetails;
}

test.describe("public critical-flow smoke", () => {
  test("login page renders the real email/password entry point", async ({ page }) => {
    const response = await page.goto("/logga-in");

    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "Logga in till Proffera" })).toBeVisible();
    await expect(page.getByLabel("E-post")).toBeVisible();
    await expect(page.getByLabel("Lösenord")).toBeVisible();
    await expect(page.getByRole("button", { name: "Logga in" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Glömt lösenordet?" })).toHaveAttribute("href", "/glomt-losenord");
  });

  test("password recovery pages are bilingual and scrub reset-token fragments without sending email", async ({ page }) => {
    let response = await page.goto("/glomt-losenord");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "Glömt lösenordet?" })).toBeVisible();
    await expect(page.getByLabel("E-post")).toBeVisible();
    await expect(page.getByRole("button", { name: "Skicka återställningslänk" })).toBeVisible();

    response = await page.goto("/glomt-losenord?lang=en");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "Forgot your password?" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send reset link" })).toBeVisible();

    response = await page.goto("/aterstall-losenord?lang=en#token=ABCDEFGHIJKLMNOPQRSTUVWX");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "Choose a new password" })).toBeVisible();
    await expect(page.getByLabel("New password", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Confirm new password", { exact: true })).toBeVisible();
    await expect.poll(() => page.url()).not.toContain("#token=");

    response = await page.goto("/aterstall-losenord");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByText("Återställningslänken är ogiltig eller har gått ut. Begär en ny länk.")).toBeVisible();
  });

  test("quote intake advances from service selection into adaptive details without submitting", async ({ page }) => {
    const response = await page.goto("/fa-offert");

    expect(response?.ok()).toBeTruthy();
    await expect(page.getByRole("heading", { level: 1, name: "Beskriv ditt uppdrag steg för steg." })).toBeVisible();
    await expect(page.getByText("Steg 1 av 6")).toBeVisible();

    await page.getByLabel("Kategori").selectOption({ index: 1 });
    await expect(page.getByLabel("Tjänstetyp")).toBeEnabled();
    await page.getByLabel("Tjänstetyp").selectOption({ index: 1 });
    await page.getByRole("button", { name: "Fortsätt" }).click();

    await expect(page.getByText("Steg 2 av 6")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Berätta lite mer om jobbet" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Tillbaka" })).toBeEnabled();
  });

  test("quote flow disables motion for progress and navigation controls in both locales", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });

    for (const flow of [
      { path: "/fa-offert", stepText: "Steg 1 av 6", back: "Tillbaka", next: "Fortsätt" },
      { path: "/en/get-quote", stepText: "Step 1 of 6", back: "Back", next: "Continue" },
    ]) {
      const response = await page.goto(flow.path);
      expect(response?.ok()).toBeTruthy();

      const stepLabel = page.getByText(flow.stepText, { exact: true });
      await expect(stepLabel).toBeVisible();
      const progressBar = stepLabel.locator("xpath=../following-sibling::div[1]/div");
      await expect(progressBar).toBeVisible();

      for (const locator of [
        progressBar,
        page.getByRole("button", { name: flow.back }),
        page.getByRole("button", { name: flow.next }),
      ]) {
        await expect.poll(() => locator.evaluate((element) => getComputedStyle(element).transitionDuration)).toBe("0s");
      }
    }
  });

  test("preserves private location and smart answers when switching Swedish into English", async ({ page }) => {
    const smartDetails = await advanceQuoteToLocation(page, {
      path: "/fa-offert",
      nextLabel: "Fortsätt",
      step2Text: "Steg 2 av 6",
      step3Text: "Steg 3 av 6",
    });

    await page.getByLabel("Gatuadress").fill("Storgatan 12");
    await page.getByLabel("Stad").fill("Södertälje");
    await page.getByLabel("Postnummer").fill("151 46");

    await Promise.all([
      page.waitForURL(/\/en\/get-quote\?resume=1$/),
      page.getByRole("button", { name: "EN English" }).click(),
    ]);

    await expect(page.getByText("Step 3 of 6")).toBeVisible();
    await expect(page.getByLabel("Street address")).toHaveValue("Storgatan 12");
    await expect(page.getByLabel("City")).toHaveValue("Södertälje");
    await expect(page.getByLabel("Postal code")).toHaveValue("151 46");
    await expect.poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), quoteLanguageDraftKey)).toBeNull();

    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByText("Step 2 of 6")).toBeVisible();
    await expectSmartDetails(page, smartDetails);
  });

  test("preserves private location and smart answers when switching English into Swedish", async ({ page }) => {
    const smartDetails = await advanceQuoteToLocation(page, {
      path: "/en/get-quote",
      nextLabel: "Continue",
      step2Text: "Step 2 of 6",
      step3Text: "Step 3 of 6",
    });

    await page.getByLabel("Street address").fill("Järnagatan 8");
    await page.getByLabel("City").fill("Södertälje");
    await page.getByLabel("Postal code").fill("151 73");

    await Promise.all([
      page.waitForURL(/\/fa-offert\?resume=1$/),
      page.getByRole("button", { name: "SV Svenska" }).click(),
    ]);

    await expect(page.getByText("Steg 3 av 6")).toBeVisible();
    await expect(page.getByLabel("Gatuadress")).toHaveValue("Järnagatan 8");
    await expect(page.getByLabel("Stad")).toHaveValue("Södertälje");
    await expect(page.getByLabel("Postnummer")).toHaveValue("151 73");
    await expect.poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), quoteLanguageDraftKey)).toBeNull();

    await page.getByRole("button", { name: "Tillbaka" }).click();
    await expect(page.getByText("Steg 2 av 6")).toBeVisible();
    await expectSmartDetails(page, smartDetails);
  });

  test("keeps an edited address when an older nearby-location callback resolves", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition(success) {
            window.setTimeout(() => {
              success({ coords: { latitude: 59.19554, longitude: 17.62525 } });
              document.documentElement.dataset.nearbyLocationCallback = "resolved";
            }, 200);
          },
        },
      });
    });

    await advanceQuoteToLocation(page, {
      path: "/fa-offert",
      nextLabel: "Fortsätt",
      step2Text: "Steg 2 av 6",
      step3Text: "Steg 3 av 6",
    });

    await page.getByRole("button", { name: "Nära mig" }).click();
    await page.getByLabel("Gatuadress").fill("Storgatan 77");
    await expect.poll(() => page.evaluate(
      () => document.documentElement.dataset.nearbyLocationCallback,
    )).toBe("resolved");
    await expect(page.getByLabel("Gatuadress")).toHaveValue("Storgatan 77");
  });

  test("discards a future-dated language draft instead of restoring it", async ({ page }) => {
    await page.addInitScript(({ key }) => {
      window.sessionStorage.setItem(key, JSON.stringify({
        savedAt: Date.now() + 60_000,
        data: { addressLine1: "Should not restore", city: "Stockholm", postalCode: "111 22" },
        smartAnswers: {},
        step: 2,
      }));
    }, { key: quoteLanguageDraftKey });

    const response = await page.goto("/en/get-quote?resume=1");
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByText("Step 1 of 6")).toBeVisible();
    await expect.poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), quoteLanguageDraftKey)).toBeNull();
  });
  test("keeps private quote data out of browser storage during locale change and reload", async ({ page }) => {
    // Keep the history in the test runner: a full document navigation would
    // otherwise replace window.__quoteStorageWrites and hide earlier writes.
    const storageWrites = [];
    await page.exposeBinding("__recordQuoteStorageWrite", (_source, key, value) => {
      storageWrites.push(`${key}=${value}`);
    });
    await page.addInitScript(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        void window.__recordQuoteStorageWrite(String(key), String(value)).catch(() => undefined);
        return original.call(this, key, value);
      };
    });
    await advanceQuoteToLocation(page, {
      path: "/fa-offert",
      nextLabel: "Fortsätt",
      step2Text: "Steg 2 av 6",
      step3Text: "Steg 3 av 6",
    });
    await page.getByLabel("Gatuadress").fill("Storgatan 99");
    await page.getByLabel("Stad").fill("Södertälje");
    await page.getByLabel("Postnummer").fill("151 40");
    await page.evaluate(() => {
      window.sessionStorage.setItem("__quote_write_probe__", "before-switch");
      window.sessionStorage.removeItem("__quote_write_probe__");
    });

    await Promise.all([
      page.waitForURL((url) => url.pathname === "/en/get-quote" && url.search === "?resume=1"),
      page.getByRole("button", { name: "EN English" }).click(),
    ]);
    await expect(page.getByLabel("Street address")).toHaveValue("Storgatan 99");
    await expect.poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), quoteLanguageDraftKey)).toBeNull();
    await page.evaluate(() => window.__recordQuoteStorageWrite("__checkpoint__", ""));
    expect(storageWrites).toContain("__quote_write_probe__=before-switch");
    expect(storageWrites).toContain("__checkpoint__=");
    for (const privateValue of ["Storgatan 99", "Södertälje", "151 40"]) {
      expect(storageWrites.join("\n")).not.toContain(privateValue);
    }

    await page.reload();
    await expect(page.getByText("Step 1 of 6")).toBeVisible();
    await expect.poll(() => page.evaluate((key) => window.sessionStorage.getItem(key), quoteLanguageDraftKey)).toBeNull();
  });
});
