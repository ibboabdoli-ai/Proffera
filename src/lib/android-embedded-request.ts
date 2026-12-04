import "server-only";
import { headers } from "next/headers";
import { isAndroidEmbeddedRequest } from "@/lib/android-embedded-subscriptions";

export async function isAndroidEmbeddedApp() {
  return isAndroidEmbeddedRequest(await headers());
}
