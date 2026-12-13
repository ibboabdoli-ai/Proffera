/** Product presentation for Android WebViews. Authentication and entitlements remain independent. */
const subscriptionSalesPages = new Set(["/priser", "/en/pricing", "/demo", "/en/demo"]);

export function isSubscriptionSalesPage(pathname: string) {
  return subscriptionSalesPages.has(pathname.replace(/\/$/, ""));
}

export function isAndroidEmbeddedRequest(headers: Pick<Headers, "get">) {
  const agent = headers.get("user-agent") ?? "";
  return headers.get("x-requested-with") === "se.proffera.app"
    || (/\bAndroid\b/i.test(agent) && /;\s*wv\s*\)/i.test(agent));
}

export function unavailableInAndroidApp() {
  return Response.json({ error: "Subscription changes are unavailable in this app.", code: "consumption_only" }, {
    status: 403,
    headers: { "Cache-Control": "private, no-store" },
  });
}
