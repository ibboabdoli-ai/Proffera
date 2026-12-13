import "server-only";

import { getSql } from "@/lib/db/server";

export const DIRECTORY_GEOCODING_LIMITS = {
  batchSize: { min: 1, max: 40, default: 20 },
  durationSeconds: { min: 45, max: 120, default: 60 },
} as const;
export const DIRECTORY_SYNC_DEADLINE_BUFFER_MS = 5_000;
export const AUTOMATIC_DIRECTORY_GEOCODING_PROVIDER = "automatic_geocoding";
// Only an in-process Operations request can carry an inherited deadline.
export const directorySyncRequestDeadlines = new WeakMap<Request, number>();

const DEFAULT_SETTINGS = {
  batchSize: DIRECTORY_GEOCODING_LIMITS.batchSize.default,
  durationSeconds: DIRECTORY_GEOCODING_LIMITS.durationSeconds.default,
};

function parseBoundedInteger(value: unknown, limits: { min: number; max: number }) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value.trim()))) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= limits.min && parsed <= limits.max ? parsed : null;
}

export function parseDirectoryGeocodingSettings(batch: unknown, duration: unknown) {
  const batchSize = parseBoundedInteger(batch, DIRECTORY_GEOCODING_LIMITS.batchSize);
  const durationSeconds = parseBoundedInteger(duration, DIRECTORY_GEOCODING_LIMITS.durationSeconds);
  return batchSize === null || durationSeconds === null ? null : { batchSize, durationSeconds };
}

export async function getDirectoryGeocodingSettings() {
  const sql = getSql({ signal: AbortSignal.timeout(3_000) });
  if (!sql) return { ...DEFAULT_SETTINGS, available: false };
  try {
    const [row] = await sql`
      select batch_size, duration_seconds from company_directory_geocoding_settings where singleton
    `;
    const saved = row && parseDirectoryGeocodingSettings(row.batch_size, row.duration_seconds);
    return { ...(saved || DEFAULT_SETTINGS), available: true };
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "42P01") throw error;
    return { ...DEFAULT_SETTINGS, available: false };
  }
}

export async function getLatestAutomaticDirectoryGeocodingRun() {
  const sql = getSql();
  if (!sql) return null;
  const [row] = await sql`
    select started_at, status, scanned_count, upserted_count, blocked_count, error_count,
      round(extract(epoch from completed_at - started_at))::int as duration_seconds
    from company_directory_sync_runs
    where provider = ${AUTOMATIC_DIRECTORY_GEOCODING_PROVIDER}
    order by started_at desc
    limit 1
  `;
  if (!row) return null;
  return {
    startedAt: new Date(String(row.started_at)),
    status: String(row.status),
    attempted: Number(row.scanned_count),
    verified: Number(row.upserted_count),
    needsReview: Number(row.blocked_count),
    errors: Number(row.error_count),
    durationSeconds: row.duration_seconds === null ? null : Number(row.duration_seconds),
  };
}
