import { put } from "@vercel/blob";
import { isPlayReviewWorkspace } from "@/lib/play-review-fixture";

import {
  getGalleryMediaBase64,
  getGalleryMediaMetadata,
  updateGalleryMediaStorage,
  type GalleryMediaMetadata,
} from "@/lib/website-gallery-db";
import { canManageWorkspaceSettings, getUserWorkspaceAccess } from "@/lib/workspace-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound() {
  return new Response("Not found", { status: 404 });
}

function cacheHeaders(
  status: "draft" | "published" | "hidden",
  etag: string,
): Record<string, string> {
  if (status !== "published") {
    return {
      "Cache-Control": "private, no-store",
      ETag: etag,
    };
  }
  return {
    "Cache-Control": "public, max-age=31536000, immutable",
    "CDN-Cache-Control": "public, s-maxage=31536000, stale-while-revalidate=86400",
    "Vercel-CDN-Cache-Control": "public, s-maxage=31536000, stale-while-revalidate=86400",
    ETag: etag,
  };
}

function externalRedirect(url: string, headers: Record<string, string>) {
  return new Response(null, {
    status: 307,
    headers: {
      ...headers,
      Location: url,
    },
  });
}

function hasBlobCredentials() {
  return Boolean(
    process.env.BLOB_READ_WRITE_TOKEN ||
      (process.env.VERCEL_OIDC_TOKEN && process.env.BLOB_STORE_ID),
  );
}

async function migrateLegacyDatabaseMedia(
  id: string,
  media: GalleryMediaMetadata,
): Promise<string | null> {
  if (!media.storageKey.startsWith("database:") || !hasBlobCredentials()) return null;

  try {
    const mediaBase64 = await getGalleryMediaBase64(id);
    if (!mediaBase64) return null;

    const buffer = Buffer.from(mediaBase64, "base64");
    const pathname = `gallery/migrated/${id}`;
    const blob = await put(pathname, buffer, {
      access: "public",
      addRandomSuffix: false,
      contentType: media.mimeType,
    });

    const updated = await updateGalleryMediaStorage(id, blob.url, pathname);
    console.log(
      JSON.stringify({
        level: "info",
        message: "Legacy gallery media migrated from Neon to Blob",
        route: "/api/gallery/media/[id]",
        mediaId: id,
        bytes: media.bytes,
        metadataUpdated: updated,
      }),
    );

    return blob.url;
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "Legacy gallery media Blob migration failed",
        route: "/api/gallery/media/[id]",
        mediaId: id,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return null;
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const media = await getGalleryMediaMetadata(id);
  if (!media || isPlayReviewWorkspace(media.workspaceId)) return notFound();

  if (media.status !== "published") {
    const access = await getUserWorkspaceAccess();
    if (
      !access.ok ||
      !canManageWorkspaceSettings(access) ||
      access.workspaceId !== media.workspaceId
    ) {
      return notFound();
    }
  }

  const etag = `"gallery-${id}-${media.bytes}"`;
  const commonCacheHeaders = cacheHeaders(media.status, etag);

  if (!media.storageKey.startsWith("database:") && media.publicUrl.startsWith("https://")) {
    return externalRedirect(media.publicUrl, commonCacheHeaders);
  }

  const migratedUrl = await migrateLegacyDatabaseMedia(id, media);
  if (migratedUrl) {
    return externalRedirect(migratedUrl, commonCacheHeaders);
  }

  if (media.status === "published" && request.headers.get("if-none-match") === etag) {
    return new Response(null, {
      status: 304,
      headers: commonCacheHeaders,
    });
  }

  const range = request.headers.get("range");
  if (range) {
    const match = /^bytes=(\d+)-(\d*)$/i.exec(range.trim());
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: {
          ...commonCacheHeaders,
          "Content-Range": `bytes */${media.bytes}`,
        },
      });
    }

    const start = Number(match[1]);
    const requestedEnd = match[2] ? Number(match[2]) : media.bytes - 1;
    const end = Math.min(requestedEnd, media.bytes - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= media.bytes) {
      return new Response(null, {
        status: 416,
        headers: {
          ...commonCacheHeaders,
          "Content-Range": `bytes */${media.bytes}`,
        },
      });
    }

    const length = end - start + 1;
    const mediaBase64 = await getGalleryMediaBase64(id, start, length);
    if (!mediaBase64) return notFound();
    const chunk = Buffer.from(mediaBase64, "base64");

    return new Response(new Uint8Array(chunk), {
      status: 206,
      headers: {
        ...commonCacheHeaders,
        "Accept-Ranges": "bytes",
        "Content-Length": String(chunk.length),
        "Content-Range": `bytes ${start}-${end}/${media.bytes}`,
        "Content-Type": media.mimeType,
      },
    });
  }

  const mediaBase64 = await getGalleryMediaBase64(id);
  if (!mediaBase64) return notFound();
  const buffer = Buffer.from(mediaBase64, "base64");

  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      ...commonCacheHeaders,
      "Accept-Ranges": "bytes",
      "Content-Length": String(buffer.length),
      "Content-Type": media.mimeType,
    },
  });
}
