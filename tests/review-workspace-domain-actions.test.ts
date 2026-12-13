import { Children, isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import AppearanceSettingsPage from "@/app/dashboard/installningar/utseende/page";
import { reviewFixture } from "@/lib/play-review-fixture";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  ensure: vi.fn(),
  remove: vi.fn(),
  status: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/db/server", () => ({ getSql: () => null }));
vi.mock("@/lib/workspace-access", () => ({ getUserWorkspaceAccess: mocks.access, canManageWorkspaceSettings: () => true }));
vi.mock("@/lib/workspace-entitlements", () => ({ hasWorkspaceFeature: () => true }));
vi.mock("@/lib/workspace-experience", () => ({
  getWorkspaceExperienceSettings: () => ({ themeKey: "clean", customDomain: "company.example.test", customDomainStatus: "disconnected" }),
  setWorkspaceCustomDomainConnectionStatus: mocks.save,
  updateWorkspaceExperienceSettings: mocks.save,
}));
vi.mock("@/lib/vercel-custom-domains", () => ({
  ensureVercelCustomDomain: mocks.ensure,
  getVercelCustomDomainStatus: mocks.status,
  removeVercelCustomDomain: mocks.remove,
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));

type Props = { children?: ReactNode; action?: () => Promise<void>; saveAction?: (data: FormData) => Promise<void>; previewDomain?: boolean };
function collectProps(node: ReactNode): Props[] {
  return Children.toArray(node).flatMap((element) => {
    if (!isValidElement<Props>(element)) return [];
    return [element.props, ...collectProps(element.props.children)];
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.access.mockResolvedValue({ ok: true, workspaceId: reviewFixture.workspaceId });
});

it("renders domain preview without live lookups and rejects a domain field before saving", async () => {
  const tree = collectProps(await AppearanceSettingsPage({}));
  const builder = tree.find((props) => props.previewDomain);
  expect(builder?.saveAction).toBeTypeOf("function");
  const data = new FormData();
  data.set("customDomain", "company.example.test");
  await expect(builder!.saveAction!(data)).rejects.toThrow("error=test_domain");
  expect(mocks.status).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.ensure).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
});

it("rechecks the authenticated workspace for each saved domain action, even from a stale normal form", async () => {
  mocks.access.mockResolvedValueOnce({ ok: true, workspaceId: "other-workspace" });
  const tree = collectProps(await AppearanceSettingsPage({}));
  const actions = tree.flatMap((props) => props.action ? [props.action] : []);
  expect(mocks.status).toHaveBeenCalledWith("company.example.test");
  expect(actions).toHaveLength(2);
  for (const action of actions) await expect(action()).rejects.toThrow("error=test_domain");
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.ensure).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
});
