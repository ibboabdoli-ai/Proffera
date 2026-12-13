import { isAndroidEmbeddedApp } from "@/lib/android-embedded-request";
import type { ReactNode } from "react";

import { MarketplaceClaimPaidCta } from "@/app/dashboard/marknadsplats/claim-paid-cta";
import { getProviderActivationState } from "@/lib/company-directory-provider-activation";
import { canManageWorkspaceMembers, getUserWorkspaceAccess } from "@/lib/workspace-access";

export default async function MarketplaceLayout({ children }: { children: ReactNode }) {
  const access = await getUserWorkspaceAccess();
  if (!access.ok || await isAndroidEmbeddedApp()) return <>{children}</>;

  const providerState = await getProviderActivationState();
  const hasLinkedClaimedProfile = Boolean(providerState.linkedProfile?.id);
  const canManageSubscription = canManageWorkspaceMembers(access);

  return (
    <>
      {children}
      {hasLinkedClaimedProfile && canManageSubscription ? (
        <div className="mx-auto w-full max-w-7xl px-4 pb-8 sm:px-6 lg:px-8">
          <MarketplaceClaimPaidCta />
        </div>
      ) : null}
    </>
  );
}
