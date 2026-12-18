import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import LoginPage from "@/app/logga-in/page";
import { SignupPage } from "@/components/signup/signup-page";
import FeatureSettingsPage from "@/app/dashboard/installningar/funktioner/page";
import MarketplaceLayout from "@/app/dashboard/marknadsplats/layout";

const mocks = vi.hoisted(() => ({ headers: vi.fn(), provider: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/auth-session", () => ({ getServerSession: async () => null }));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
vi.mock("@/lib/db/server", () => ({ getSql: () => null }));
vi.mock("@/lib/workspace-access", () => ({
  getUserWorkspaceAccess: async () => ({ ok: true, workspaceId: "ordinary-workspace" }),
  canManageWorkspaceSettings: () => true,
  canManageWorkspaceMembers: () => true,
}));
vi.mock("@/lib/company-directory-provider-activation", () => ({ getProviderActivationState: mocks.provider }));
vi.mock("@/lib/workspace-entitlements", () => ({
  getWorkspaceEntitlements: async () => [
    { featureKey: "trial-feature", name: "Trial", canStartTrial: true, trialDays: 14, accessState: "locked" },
    { featureKey: "used-trial", name: "Locked", canStartTrial: false, accessState: "locked" },
    { featureKey: "existing", name: "Included feature", workspaceEnabled: true, hasAccess: true, accessState: "included" },
  ],
}));

beforeEach(() => {
  mocks.headers.mockResolvedValue(new Headers({ "user-agent": "Mozilla/5.0 (Linux; Android 15; sdk_gphone64; wv) AppleWebKit/537.36 Mobile Safari/537.36" }));
  mocks.provider.mockReset().mockResolvedValue({ linkedProfile: { id: "ordinary-profile" } });
});

it.each(["sv", "en"] as const)("preserves sign-in, free trial signup and account deletion without linking to a paid plan (%s)", async (locale) => {
  const signIn = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ lang: locale, plan: "professional" }) }));
  expect(signIn).toContain(locale === "sv" ? 'href="/skapa-konto"' : 'href="/en/create-account"');
  expect(signIn).toContain("/glomt-losenord");
  expect(signIn).toContain("leads@proffera.se");
  expect(signIn).not.toContain('href="/' + (locale === "en" ? "en/" : "") + 'demo"');
  const signup = renderToStaticMarkup(await SignupPage({ locale, initialPlan: "professional" }));
  expect(signup).toContain(locale === "sv" ? "Plan att prova gratis" : "Plan to try for free");
  expect(signup).toContain('value="professional"');
  expect(signup).toContain('value="starter"');
  expect(signup).not.toContain("SEK");
  expect(signup).not.toContain("&amp;plan=");
  expect(signup).not.toContain('href="/' + (locale === "en" ? "en/" : "") + 'demo"');
});

it("retains available feature trials, existing access controls and normal web upgrade", async () => {
  const app = renderToStaticMarkup(await FeatureSettingsPage({}));
  expect(app).toContain("Aktivera gratis i 14 dagar");
  expect(app).toContain("Inaktivera");
  expect(app).not.toContain("#billing");
  mocks.headers.mockResolvedValue(new Headers());
  const web = renderToStaticMarkup(await FeatureSettingsPage({}));
  expect(web).toContain("Uppgradera plan");
  expect(web).toContain("#billing");
});

it("keeps the business directory open without an upgrade prompt for the same owner", async () => {
  const app = renderToStaticMarkup(await MarketplaceLayout({ children: "Company directory" }));
  expect(app).toBe("Company directory");
  expect(mocks.provider).not.toHaveBeenCalled();
  mocks.headers.mockResolvedValue(new Headers());
  const web = renderToStaticMarkup(await MarketplaceLayout({ children: "Company directory" }));
  expect(web).toContain("data-marketplace-claim-paid-cta");
});
