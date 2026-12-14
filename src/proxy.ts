import { NextRequest, NextResponse } from "next/server";

import { resolveAdminArea } from "./lib/admin-navigation";
import { isAndroidEmbeddedRequest, isSubscriptionSalesPage } from "./lib/android-embedded-subscriptions";
import { isMariaPaymentStandalonePath, MARIA_PAYMENT_SHELL_HEADER } from "./lib/maria-payment-standalone";
import { resolvePublicRequestLocale } from "./lib/public-locale";
import { resolvePublicCustomDomain } from "./lib/public-site-domain-routing";
import {
  hostnameFromHostHeader,
  isPlatformHost,
  isMariaHost,
  isPrimeViewHost,
  isPublicPageRouteAllowedForHost,
} from "./lib/public-site-domains";

const CHAT_ORIGIN = "https://chat.proffera.se";
const PROFFERA_TENANT = "proffera";
const PROFFERA_CLIENT_ID = "proffera";
const NOINDEX_VALUE = "noindex, nofollow";
const ADMIN_PATH_HEADER = "x-proffera-admin-path";
const REQUEST_ID_HEADER = "x-proffera-request-id";
const PUBLIC_SERVICE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Return a non-indexable 404 and preserve the request correlation ID. */
function notFound(requestId?: string) {
  const headers = new Headers({ "X-Robots-Tag": NOINDEX_VALUE });
  if (requestId) headers.set(REQUEST_ID_HEADER, requestId);
  return new Response("Not found", {
    status: 404,
    headers,
  });
}

/** Decode a service path without trusting malformed URL encoding. */
function decodePublicServiceSlug(pathname: string) {
  try {
    return decodeURIComponent(pathname.slice("/tjanster/".length)).trim().toLowerCase();
  } catch {
    return "";
  }
}

/** Build a platform chat redirect with its explicit tenant identity. */
function chatUrl(pathname: string, search = "") {
  const url = new URL(pathname, CHAT_ORIGIN);
  const params = new URLSearchParams(search);

  for (const [key, value] of params.entries()) {
    url.searchParams.set(key, value);
  }

  if (!url.searchParams.has("tenant")) {
    url.searchParams.set("tenant", PROFFERA_TENANT);
  }

  return url;
}

/** Build the canonical Proffera widget configuration redirect URL. */
function widgetConfigUrl(search = "") {
  const url = new URL("/api/widget-config", CHAT_ORIGIN);
  const params = new URLSearchParams(search);

  for (const [key, value] of params.entries()) {
    url.searchParams.set(key, value);
  }

  if (!url.searchParams.has("clientId")) {
    url.searchParams.set("clientId", PROFFERA_CLIENT_ID);
  }

  return url;
}

/** Match the authenticated dashboard route family. */
function isDashboardPath(pathname: string) {
  return pathname === "/dashboard" || pathname.startsWith("/dashboard/");
}

/** Match the restricted platform-admin route family. */
function isAdminPath(pathname: string) {
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

/** Reuse a valid correlation ID or create one for this request. */
function resolveRequestId(request: NextRequest) {
  const incoming = String(request.headers.get(REQUEST_ID_HEADER) ?? "").trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(incoming)) {
    return incoming.toLowerCase();
  }
  return globalThis.crypto.randomUUID();
}

/** Strip untrusted shell markers before forwarding trusted request headers. */
function requestHeadersWithRequestId(request: NextRequest, requestId: string) {
  const requestHeaders = new Headers(request.headers);
  // Never trust a client-supplied shell override on dashboards or other routes.
  requestHeaders.delete(MARIA_PAYMENT_SHELL_HEADER);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  return requestHeaders;
}

/** Attach the same correlation ID to the outgoing response. */
function withResponseRequestId<T extends Response>(response: T, requestId: string) {
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

/** Rewrite a request while preserving trusted, sanitized headers. */
function rewriteWithRequestId(request: NextRequest, destination: URL, requestId: string) {
  return withResponseRequestId(
    NextResponse.rewrite(destination, {
      request: { headers: requestHeadersWithRequestId(request, requestId) },
    }),
    requestId,
  );
}

/** Redirect while retaining the request correlation ID. */
function redirectWithRequestId(destination: URL, requestId: string) {
  return withResponseRequestId(NextResponse.redirect(destination), requestId);
}

/** Forward authenticated dashboard pages with no-index response headers. */
function allowDashboardWithNoIndex(request: NextRequest, requestId: string) {
  const response = NextResponse.next({
    request: { headers: requestHeadersWithRequestId(request, requestId) },
  });
  response.headers.set("X-Robots-Tag", NOINDEX_VALUE);
  return withResponseRequestId(response, requestId);
}

/** Forward the verified admin route for server-side RBAC checks. */
function allowAdminWithPath(request: NextRequest, requestId: string) {
  const requestHeaders = requestHeadersWithRequestId(request, requestId);
  requestHeaders.set(ADMIN_PATH_HEADER, request.nextUrl.pathname);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  response.headers.set("X-Robots-Tag", NOINDEX_VALUE);
  return withResponseRequestId(response, requestId);
}

/** Allow a public route and mark only an exact authorized Maria payment path for a standalone shell. */
function allowPublicPath(request: NextRequest, requestId: string) {
  const requestHeaders = requestHeadersWithRequestId(request, requestId);
  requestHeaders.delete("x-proffera-locale");
  // Only an exact Maria payment URL receives the trusted standalone shell.
  // Production MUST be on Maria's branded host, never the Proffera platform.
  const paymentPath = isMariaPaymentStandalonePath(request.nextUrl.pathname);
  const previewPayment = process.env.VERCEL_ENV === "preview"
    && isPlatformHost(request.headers.get("host") ?? request.nextUrl.host);
  const brandedProductionPayment = process.env.VERCEL_ENV === "production"
    && isMariaHost(request.headers.get("host") ?? request.nextUrl.host)
    && process.env.PROFFERA_MARIA_PUBLIC_SITE_ENABLED === "true";
  if (paymentPath && (previewPayment || brandedProductionPayment)) {
    requestHeaders.set(MARIA_PAYMENT_SHELL_HEADER, "1");
  }

  const locale = resolvePublicRequestLocale(
    request.nextUrl.pathname,
    request.nextUrl.searchParams.get("lang"),
  );
  if (locale === "en") requestHeaders.set("x-proffera-locale", "en");

  return withResponseRequestId(NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  }), requestId);
}

/** Enforce host-specific page routing, canonicalization, and trusted shell markers before rendering. */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const requestId = resolveRequestId(request);
  // A dotted DNS apex has a different browser Origin from the canonical host.
  // Redirect before strict Production booking-origin validation rejects POSTs.
  const dottedMariaApex = hostnameFromHostHeader(host) === "makeupbymaria.se"
    && (host.trim().toLowerCase().split(":", 1)[0] === "makeupbymaria.se."
      || request.nextUrl.hostname.toLowerCase() === "makeupbymaria.se.");

  // Canonicalize public Maria pages BEFORE rendering or posting bookings.
  // The www origin is deliberately not accepted by the Production booking API.
  if (process.env.VERCEL_ENV === "production"
    && process.env.PROFFERA_MARIA_PUBLIC_SITE_ENABLED === "true"
    && (hostnameFromHostHeader(host) === "www.makeupbymaria.se" || dottedMariaApex)
    && isPublicPageRouteAllowedForHost(host, pathname)) {
    const canonical = request.nextUrl.clone();
    canonical.protocol = "https:";
    canonical.hostname = "makeupbymaria.se";
    canonical.port = "";
    return redirectWithRequestId(canonical, requestId);
  }

  if (!isPublicPageRouteAllowedForHost(host, pathname)) {
    return notFound(requestId);
  }

  if (isPlatformHost(host) && isSubscriptionSalesPage(pathname) && isAndroidEmbeddedRequest(request.headers)) {
    const login = new URL("/logga-in", request.url);
    if (pathname.startsWith("/en/")) login.searchParams.set("lang", "en");
    const response = redirectWithRequestId(login, requestId);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.append("Vary", "User-Agent, X-Requested-With");
    return response;
  }

  // Direct demo HTML keeps its own noindex response, while the branded root
  // rewrites to the same template without inheriting demo-only metadata.
  // Maria hosts cannot request these internal HTML paths directly.
  if (pathname === "/demo/makeup-by-maria-v2.html" || pathname === "/demo/makeup-by-maria.html") {
    const response = allowPublicPath(request, requestId);
    response.headers.set("X-Robots-Tag", NOINDEX_VALUE);
    return response;
  }

  // Branded landing is explicitly gated and independent of real bookings.
  // Never redirect the existing holding-page domain during preparation.
  if (isMariaHost(host) && pathname === "/") {
    if (process.env.VERCEL_ENV !== "production"
      || process.env.PROFFERA_MARIA_PUBLIC_SITE_ENABLED !== "true") {
      return notFound(requestId);
    }
    const url = request.nextUrl.clone();
    url.pathname = "/demo/makeup-by-maria-v2.html";
    return rewriteWithRequestId(request, url, requestId);
  }

  // PrimeView keeps its bespoke public site while generic customer domains use
  // the workspace-selected public destination below.
  if (isPrimeViewHost(host) && pathname === "/") {
    return rewriteWithRequestId(request, new URL("/demo/primeview", request.url), requestId);
  }

  // Keep the customer on primeviewwindowcare.co.uk/booking while serving the
  // dedicated precision-pricing booking experience internally.
  if (isPrimeViewHost(host) && pathname === "/booking") {
    const url = request.nextUrl.clone();
    url.pathname = "/primeview-booking";
    return rewriteWithRequestId(request, url, requestId);
  }

  // Existing workspaces remain booking-first by default. A workspace can opt in
  // to its public business site without changing or reattaching the domain.
  if (pathname === "/" && !isPlatformHost(host)) {
    const target = await resolvePublicCustomDomain(host);
    if (!target) return notFound(requestId);

    const url = request.nextUrl.clone();
    url.pathname = target.publicHomeMode === "website"
      ? `/foretag/${encodeURIComponent(target.workspaceSlug)}`
      : `/boka/${encodeURIComponent(target.bookingSlug)}`;
    return rewriteWithRequestId(request, url, requestId);
  }

  // Website-mode custom domains expose clean service URLs while the internal
  // tenant route remains workspace-scoped. Platform /tjanster routes are not changed.
  if (!isPlatformHost(host) && !isPrimeViewHost(host) && (pathname === "/tjanster" || pathname.startsWith("/tjanster/"))) {
    const target = await resolvePublicCustomDomain(host);
    if (!target || target.publicHomeMode !== "website") return notFound(requestId);

    if (pathname === "/tjanster") {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      url.hash = "tjanster";
      return redirectWithRequestId(url, requestId);
    }

    const serviceSlug = decodePublicServiceSlug(pathname);
    if (!PUBLIC_SERVICE_SLUG.test(serviceSlug)) return notFound(requestId);

    const url = request.nextUrl.clone();
    url.pathname = `/foretag/${encodeURIComponent(target.workspaceSlug)}/tjanster/${encodeURIComponent(serviceSlug)}`;
    return rewriteWithRequestId(request, url, requestId);
  }

  if (pathname.startsWith("/app/")) {
    return redirectWithRequestId(chatUrl(pathname, search), requestId);
  }

  if (pathname === "/api/widget-config") {
    return redirectWithRequestId(widgetConfigUrl(search), requestId);
  }

  if (isDashboardPath(pathname)) {
    return allowDashboardWithNoIndex(request, requestId);
  }

  if (isAdminPath(pathname)) {
    // The proxy runs for every matched request, including App Router RSC/client
    // navigations where a shared layout may be reused. Keep the layout check as
    // defense in depth, but reject unmapped Admin route families here first.
    if (!resolveAdminArea(pathname)) return notFound(requestId);
    return allowAdminWithPath(request, requestId);
  }

  // Internal admin mutation routes authenticate with Better Auth / Platform
  // Admin RBAC inside the route itself. They intentionally do not use a shared
  // Basic Auth secret at the proxy boundary.
  return allowPublicPath(request, requestId);
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\..*).*)",
    "/api/widget-config",
    // Explicit HTML matcher entries prevent dotted static demo paths bypassing
    // the Maria branded-host allowlist (other static assets remain excluded).
    "/demo/makeup-by-maria.html",
    "/demo/makeup-by-maria-v2.html",
  ],
};
