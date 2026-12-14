import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import {
  processCompanyDirectoryDiscoveryQueue,
  processNewCompanyDirectoryDiscoveryQueueBatch,
} from "@/lib/company-directory-discovery-queue";
import { syncCompanyDirectory } from "@/lib/company-directory-engine";
import { geocodeDirectoryProviderPointsFromScheduler } from "@/lib/company-directory-geocoding";
import {
  DIRECTORY_GEOCODING_LIMITS,
  DIRECTORY_SYNC_DEADLINE_BUFFER_MS,
  directorySyncRequestDeadlines,
} from "@/lib/company-directory-geocoding-settings";
import { revalidatePublishedCompanyDirectoryBatch } from "@/lib/company-directory-published-revalidation";
import { autoPublishReadyHighConfidenceCompanyDirectoryBatch } from "@/lib/company-directory-ready-auto-publish";
import { enrichReadyCompanyDirectoryScbBatch } from "@/lib/company-directory-ready-scb-enrichment";
import { getSql } from "@/lib/db/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const AUTOMATIC_QUEUE_CRON_BATCH_SIZE = 5;
// At 15-minute intervals, two checks per run cannot renew 1,405 companies in seven days.
const PUBLISHED_REVALIDATION_AUTOMATIC_BATCH_SIZE = 3;
const AUTOMATIC_QUEUE_HISTORY_PROVIDER = "automatic_queue";

const EMPTY_QUEUE_RESULT = {
  claimed: 0,
  processed: 0,
  published: 0,
  blocked: 0,
  errors: 0,
  errorSummary: "",
};

const FAILED_PUBLISHED_REVALIDATION_RESULT = {
  skipped: true,
  reason: "worker_error",
  selected: 0,
  revalidated: 0,
  keptPublished: 0,
  movedToReview: 0,
  deferred: 0,
  errors: 1,
  errorSummary: "Published revalidation worker failed",
  reviewSummary: "",
  remaining: null as number | null,
};

type AutomaticQueueRun = {
  status: "completed" | "failed";
  startedAt: string;
  scanned: number;
  upserted: number;
  published: number;
  blocked: number;
  errors: number;
  errorSummary: string;
};

function bearerMatches(authorization: string | null, secret: string | undefined) {
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(authorization ?? "");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function authorizedSchedulerRequest(request: Request) {
  const authorization = request.headers.get("authorization");
  return bearerMatches(authorization, process.env.CRON_SECRET)
    || bearerMatches(authorization, process.env.PRODUCTION_SCHEDULER_SECRET);
}

function automaticQueueErrorSummary(...values: string[]) {
  return values.map((value) => value.trim()).filter(Boolean).join(" | ").slice(0, 4000);
}

async function recordAutomaticQueueSyncRun(run: AutomaticQueueRun) {
  const sql = getSql();
  if (!sql) throw new Error("Cannot record directory history");

  await sql`
    insert into company_directory_sync_runs (
      provider, status, scanned_count, upserted_count, published_count,
      blocked_count, error_count, error_summary, started_at, completed_at
    ) values (
      ${AUTOMATIC_QUEUE_HISTORY_PROVIDER}, ${run.status}, ${run.scanned}, ${run.upserted},
      ${run.published}, ${run.blocked}, ${run.errors}, ${run.errorSummary},
      ${run.startedAt}::timestamptz, now()
    )
  `;
}

async function recordAutomaticQueueSyncRunSafely(run: AutomaticQueueRun) {
  try {
    await recordAutomaticQueueSyncRun(run);
    return true;
  } catch (error) {
    console.error("Company directory automatic queue history write failed", error);
    return false;
  }
}

async function revalidatePublishedCompanyDirectorySafely(deadlineAt: number) {
  try {
    return await revalidatePublishedCompanyDirectoryBatch(
      PUBLISHED_REVALIDATION_AUTOMATIC_BATCH_SIZE,
      { deadlineAt },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Published revalidation worker failed";
    console.error("Company directory published revalidation failed inside automatic queue", error);
    return {
      ...FAILED_PUBLISHED_REVALIDATION_RESULT,
      errorSummary: message,
    };
  }
}

async function enrichReadyScbSafely(deadlineAt: number) {
  try {
    return await enrichReadyCompanyDirectoryScbBatch({ deadlineAt });
  } catch {
    console.error("Ready SCB batch unavailable");
    return {
      skipped: false, reason: "worker_error", attempted: 0, saved: 0, factsRefreshed: 0,
      scanned: 0, deferred: 0, errors: 1, errorSummary: "Ready SCB batch unavailable",
    };
  }
}

async function geocodePublishedProvidersSafely(deadlineAt: number, syncStartedAt: number) {
  try {
    return await geocodeDirectoryProviderPointsFromScheduler(deadlineAt, syncStartedAt);
  } catch {
    console.error("Scheduled Directory geocoding failed");
    return { skipped: false, reason: "worker_error" } as const;
  }
}

export async function GET(request: Request) {
  if (!authorizedSchedulerRequest(request)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const enabled = process.env.COMPANY_DIRECTORY_SYNC_ENABLED === "true";
  if (!enabled) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: "Company directory sync is disabled",
    });
  }

  const profileProcessingEnabled = process.env.COMPANY_DIRECTORY_PROFILE_PROCESSING_ENABLED === "true";
  if (!profileProcessingEnabled) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: "Company directory profile processing is disabled",
    });
  }

  const mode = process.env.COMPANY_DIRECTORY_DISCOVERY_MODE?.trim().toLowerCase();
  const automaticQueueStartedAtMs = Date.now();
  const automaticQueueStartedAt = new Date(automaticQueueStartedAtMs).toISOString();
  const geocodingDeadlineAt = (
    directorySyncRequestDeadlines.get(request) ?? automaticQueueStartedAtMs + maxDuration * 1_000
  ) - DIRECTORY_SYNC_DEADLINE_BUFFER_MS;
  const revalidationDeadlineAt = Math.min(
    geocodingDeadlineAt,
    automaticQueueStartedAtMs + DIRECTORY_GEOCODING_LIMITS.durationSeconds.default * 1_000
      - DIRECTORY_SYNC_DEADLINE_BUFFER_MS,
  );

  try {
    if (mode === "automatic") {
      const readyAutoPublish = await autoPublishReadyHighConfidenceCompanyDirectoryBatch();
      const newCompanies = await processNewCompanyDirectoryDiscoveryQueueBatch(AUTOMATIC_QUEUE_CRON_BATCH_SIZE);
      const remainingBatchSize = Math.max(0, AUTOMATIC_QUEUE_CRON_BATCH_SIZE - newCompanies.claimed);
      const result = remainingBatchSize > 0
        ? await processCompanyDirectoryDiscoveryQueue(remainingBatchSize)
        : EMPTY_QUEUE_RESULT;
      const publishedRevalidation = await revalidatePublishedCompanyDirectorySafely(revalidationDeadlineAt);
      // Share the existing request budget. A saved workplace is evaluated by the
      // normal Ready publication gate on the next pass, never by the fetcher.
      const readyScb = await enrichReadyScbSafely(revalidationDeadlineAt);
      const geocoding = await geocodePublishedProvidersSafely(geocodingDeadlineAt, automaticQueueStartedAtMs);
      const geoErrors = "errors" in geocoding ? geocoding.errors
        : Number(geocoding.reason === "worker_error" || geocoding.reason === "not_configured");
      const history = {
        scanned: readyAutoPublish.scanned + newCompanies.claimed + result.claimed
          + publishedRevalidation.selected + readyScb.attempted,
        upserted: newCompanies.processed + result.processed
          + publishedRevalidation.revalidated + readyScb.saved + readyScb.factsRefreshed,
        published: readyAutoPublish.published + newCompanies.published + result.published,
        blocked: newCompanies.blocked + result.blocked + publishedRevalidation.movedToReview,
        errors: readyAutoPublish.errors + newCompanies.errors + result.errors
          + publishedRevalidation.errors + readyScb.errors + geoErrors,
        errorSummary: automaticQueueErrorSummary(
          readyAutoPublish.errorSummary,
          newCompanies.errorSummary,
          result.errorSummary,
          publishedRevalidation.errorSummary,
          readyScb.errorSummary,
          geoErrors ? "Geocoding errors: " + geoErrors : "",
        ),
      };

      const historyRecorded = await recordAutomaticQueueSyncRunSafely({
        status: history.errors > 0 ? "failed" : "completed",
        startedAt: automaticQueueStartedAt,
        ...history,
      });
      const errors = history.errors + Number(!historyRecorded);
      // A partial result is acknowledged without replaying successful work.
      return NextResponse.json({
        ok: errors === 0,
        mode: "automatic_queue",
        ...result,
        ...history,
        errors,
        errorSummary: automaticQueueErrorSummary(history.errorSummary, historyRecorded ? "" : "History write failed"),
        claimed: newCompanies.claimed + result.claimed,
        processed: newCompanies.processed + result.processed,
        readyScb,
        newCompanies,
        readyAutoPublish,
        publishedRevalidation,
        historyRecorded,
        geocoding,
      }, { status: errors ? 207 : 200 });
    }

    if (!process.env.COMPANY_DIRECTORY_SOURCE_URL?.trim()) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "Company directory source is not configured",
      });
    }

    const result = await syncCompanyDirectory();
    return NextResponse.json({ ok: true, mode: mode || "seed", ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Company directory sync failed";
    if (mode === "automatic") {
      await recordAutomaticQueueSyncRunSafely({
        status: "failed",
        startedAt: automaticQueueStartedAt,
        scanned: 0,
        upserted: 0,
        published: 0,
        blocked: 0,
        errors: 1,
        errorSummary: message,
      });
    }
    console.error("Company directory sync cron failed", error);
    return NextResponse.json(
      {
        ok: false,
        error: message,
      },
      { status: 500 },
    );
  }
}
