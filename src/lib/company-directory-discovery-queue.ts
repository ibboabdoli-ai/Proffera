import "server-only";

import { randomUUID } from "node:crypto";

import { getSql } from "@/lib/db/server";
import { upsertCompanyDirectoryCandidate } from "@/lib/company-directory-engine";
import { enrichCompanyDirectoryOfficialFactsForProfile } from "@/lib/company-directory-official-facts";
import { isBolagsverketOrganizationNotFoundError } from "@/lib/company-directory-official-facts-errors";
import { normalizeSniCode, type NormalizedDirectoryCandidate } from "@/lib/company-directory-policy";
import { autoPublishCompanyDirectoryProfileIfSafe } from "@/lib/company-directory-publication";
import { verifyOfficialCompanyCandidate } from "@/lib/company-directory-source";

const DEFAULT_PROVIDER = "bolagsverket_vardefulla_datamangder";
const MAX_INGEST_PER_REQUEST = 500;
const MAX_PROCESS_PER_RUN = 20;
const LEASE_MINUTES = 15;
const MAX_ATTEMPTS = 5;

type EnqueueInput = {
  provider?: string;
  sourceUrl?: string;
  fingerprint: string;
  candidates: Array<{
    organizationNumber: string;
    primarySniCode: string;
  }>;
  discoveredCount?: number;
  acceptedCount: number;
  received: number;
  offset: number;
  final?: boolean;
};

function text(value: unknown) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function normalizeOrganizationNumber(value: unknown) {
  return text(value).replace(/\D/g, "");
}

function normalizePrimarySniCode(value: unknown) {
  const digits = text(value).replace(/\D/g, "");
  return /^\d{4,5}$/.test(digits) ? digits : "";
}

function boundedInteger(value: unknown, fallback: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(parsed)));
}

function safeProvider(value: unknown) {
  return text(value).slice(0, 120) || DEFAULT_PROVIDER;
}

function safeSourceUrl(value: unknown) {
  const raw = text(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:") return "";
    if (host !== "bolagsverket.se" && !host.endsWith(".bolagsverket.se")) return "";
    return url.toString().slice(0, 2000);
  } catch {
    return "";
  }
}

function safeFingerprint(value: unknown) {
  const normalized = text(value).toLowerCase();
  return /^[a-f0-9]{32,128}$/.test(normalized) ? normalized : "";
}

function detailVerificationConfigured() {
  const detail = process.env.COMPANY_DIRECTORY_DETAIL_URL_TEMPLATE?.trim();
  const staticToken = process.env.COMPANY_DIRECTORY_SOURCE_BEARER_TOKEN?.trim();
  const oauth = process.env.COMPANY_DIRECTORY_TOKEN_URL?.trim()
    && process.env.BOLAGSVERKET_CLIENT_ID?.trim()
    && process.env.BOLAGSVERKET_CLIENT_SECRET?.trim();
  return Boolean(detail && (staticToken || oauth));
}

function seedCandidate(
  organizationNumber: string,
  provider: string,
  primarySniCode: string,
): NormalizedDirectoryCandidate {
  return {
    countryCode: "SE",
    organizationNumber,
    organizationKind: "unknown",
    legalName: "",
    displayName: "",
    legalForm: "",
    organizationStatus: "",
    isActive: false,
    fTaxStatus: "",
    vatStatus: "",
    employerStatus: "",
    primarySniCode: normalizeSniCode(primarySniCode),
    primarySniLabel: "",
    primarySniVerified: false,
    activityDescription: "",
    addressLine1: "",
    postalCode: "",
    city: "",
    municipality: "",
    region: "",
    officialSource: provider,
    sourceRecordId: organizationNumber,
    sourceUpdatedAt: null,
  };
}

export async function enqueueCompanyDirectoryCandidates(input: EnqueueInput) {
  const sql = getSql();
  if (!sql) throw new Error("Database is not configured");

  const provider = safeProvider(input.provider);
  const sourceUrl = safeSourceUrl(input.sourceUrl);
  const fingerprint = safeFingerprint(input.fingerprint);
  if (!sourceUrl) throw new Error("An official Bolagsverket source URL is required");
  if (!fingerprint) throw new Error("A valid discovery fingerprint is required");

  const candidatesByOrganizationNumber = new Map<string, string>();
  for (const candidate of input.candidates.slice(0, MAX_INGEST_PER_REQUEST)) {
    const organizationNumber = normalizeOrganizationNumber(candidate.organizationNumber);
    if (organizationNumber.length !== 10) continue;
    const primarySniCode = normalizePrimarySniCode(candidate.primarySniCode);
    const existing = candidatesByOrganizationNumber.get(organizationNumber) ?? "";
    if (existing && primarySniCode && existing !== primarySniCode) {
      throw new Error(`Conflicting primary SNI codes for ${organizationNumber}`);
    }
    candidatesByOrganizationNumber.set(organizationNumber, primarySniCode || existing);
  }
  const candidates = [...candidatesByOrganizationNumber].map(([organizationNumber, primarySniCode]) => ({
    organizationNumber,
    primarySniCode,
  }));
  const discoveredCount = Math.max(0, Math.floor(Number(input.discoveredCount) || 0));
  const acceptedCount = input.acceptedCount;
  const end = input.offset + input.received;
  if (!Number.isSafeInteger(input.offset) || input.offset < 0
    || !Number.isSafeInteger(input.received) || input.received <= 0 || input.received > MAX_INGEST_PER_REQUEST
    || !Number.isSafeInteger(acceptedCount) || acceptedCount > discoveredCount
    || candidates.length > input.received || end > acceptedCount || input.final !== (end === acceptedCount)) {
    throw new Error("Invalid discovery batch progress");
  }
  const itemsJson = JSON.stringify(candidates.map((candidate) => ({
    organization_number: candidate.organizationNumber,
    primary_sni_code: candidate.primarySniCode,
  })));

  // The receipt and queue change commit together. Replaying a prefix is safe.
  // A filtered batch may enqueue zero rows but still advances by the raw input size.
  const [receipt] = await sql`
    with receipt as (
      insert into company_directory_source_snapshots (
        provider, source_url, fingerprint, status, discovered_count, accepted_count,
        first_seen_at, last_seen_at, completed_at
      )
      select ${provider}, ${sourceUrl}, ${fingerprint}, ${input.final ? "completed" : "processing"},
        ${discoveredCount}, ${end}, now(), now(), case when ${input.final} then now() else null end
      where ${input.offset}::int = 0 or exists (
        select 1 from company_directory_source_snapshots prior
        where prior.provider = ${provider} and prior.fingerprint = ${fingerprint}
          and prior.accepted_count >= ${input.offset}
      )
      on conflict (provider, fingerprint) do update set
        status = case when excluded.status = 'completed' then 'completed' else company_directory_source_snapshots.status end,
        accepted_count = greatest(company_directory_source_snapshots.accepted_count, excluded.accepted_count),
        last_seen_at = now(),
        completed_at = coalesce(company_directory_source_snapshots.completed_at, excluded.completed_at)
      where company_directory_source_snapshots.discovered_count = excluded.discovered_count
        and company_directory_source_snapshots.source_url = excluded.source_url
        and company_directory_source_snapshots.accepted_count between ${input.offset} and ${acceptedCount}
        and (company_directory_source_snapshots.status <> 'completed'
          or company_directory_source_snapshots.accepted_count = ${acceptedCount})
      returning id
    ), queued as (
      insert into company_directory_discovery_queue (
        country_code, organization_number, primary_sni_code, provider, source_fingerprint, source_url,
        state, attempt_count, next_attempt_at, first_seen_at, last_seen_at
      )
      select
        'SE', item.organization_number, item.primary_sni_code, ${provider}, ${fingerprint}, ${sourceUrl},
        'pending_verify', 0, now(), now(), now()
      from jsonb_to_recordset(${itemsJson}::jsonb)
        as item(organization_number text, primary_sni_code text)
      cross join receipt
      where true
      on conflict (country_code, organization_number) do update set
        primary_sni_code = excluded.primary_sni_code,
        provider = excluded.provider,
        source_url = excluded.source_url,
        source_fingerprint = excluded.source_fingerprint,
        last_seen_at = now(),
        state = case when company_directory_discovery_queue.state not in ('claimed', 'processing')
          then 'pending_verify' else company_directory_discovery_queue.state end,
        attempt_count = case when company_directory_discovery_queue.state not in ('claimed', 'processing')
          then 0 else company_directory_discovery_queue.attempt_count end,
        next_attempt_at = case when company_directory_discovery_queue.state not in ('claimed', 'processing')
          then now() else company_directory_discovery_queue.next_attempt_at end,
        last_error = case when company_directory_discovery_queue.state not in ('claimed', 'processing')
          then '' else company_directory_discovery_queue.last_error end
      -- A snapshot identifies a whole archive partition. Only a change to this
      -- company's verification input can reset retries or invalidate its lease.
      where excluded.primary_sni_code <> ''
        and company_directory_discovery_queue.primary_sni_code <> excluded.primary_sni_code
      returning id
    )
    select (select count(*)::int from queued) as changed from receipt
  `;
  if (!receipt) throw new Error("Missing or inconsistent prior discovery batch");

  return {
    provider,
    fingerprint,
    accepted: candidates.length,
    changed: Number(receipt.changed),
    acceptedTotal: acceptedCount,
    final: Boolean(input.final),
  };
}

async function reassertTerminalQueueFailure(input: {
  id: string;
  profileId: string;
  attemptCount: number;
  sourceFingerprint: string;
  error: string;
}) {
  const sql = getSql();
  if (!sql) return;
  await sql`
    update company_directory_discovery_queue
    set state = 'failed',
        locked_at = null,
        lock_token = null,
        last_error = ${input.error.slice(0, 1000)},
        next_attempt_at = now() + interval '24 hours'
    where id = ${input.id}::uuid
      and profile_id = ${input.profileId}::uuid
      and attempt_count = ${input.attemptCount}
      and source_fingerprint = ${input.sourceFingerprint}
  `;
}

async function recoverStaleQueueLeases() {
  const sql = getSql();
  if (!sql) throw new Error("Database is not configured");

  const recovered = await sql`
    update company_directory_discovery_queue
    set state = case when attempt_count >= ${MAX_ATTEMPTS} then 'failed' else 'pending_verify' end,
        locked_at = null,
        lock_token = null,
        next_attempt_at = case
          when attempt_count >= ${MAX_ATTEMPTS} then now() + interval '24 hours'
          else now()
        end,
        last_error = case
          when last_error = '' then 'verification lease expired before completion'
          else last_error
        end
    where state = 'processing'
      and locked_at < now() - (${LEASE_MINUTES}::text || ' minutes')::interval
    returning id::text, profile_id::text, source_fingerprint, attempt_count, last_error
  `;

  for (const row of recovered) {
    const attemptCount = Number(row.attempt_count) || 0;
    const profileId = text(row.profile_id);
    if (attemptCount < MAX_ATTEMPTS || !profileId) continue;

    await sql`
      update company_directory_profiles
      set publication_status = 'review',
          updated_at = now()
      where id = ${profileId}::uuid
        and publication_status = 'ready'
    `;
    await reassertTerminalQueueFailure({
      id: text(row.id),
      profileId,
      attemptCount,
      sourceFingerprint: text(row.source_fingerprint),
      error: text(row.last_error) || "verification lease expired before completion",
    });
  }
}

type QueueClaimOptions = {
  organizationNumber?: string;
  requireUnprofiled?: boolean;
  pilotRetryPrefix?: string;
};

async function claimQueueBatch(limit: number, options: QueueClaimOptions = {}) {
  const sql = getSql();
  if (!sql) throw new Error("Database is not configured");
  const token = randomUUID();
  const organizationNumber = normalizeOrganizationNumber(options.organizationNumber);
  const requireUnprofiled = Boolean(options.requireUnprofiled);
  const pilotRetryPrefix = text(options.pilotRetryPrefix);

  const rows = await sql`
    with candidates as (
      select queue.id
      from company_directory_discovery_queue queue
      where queue.state = 'pending_verify'
        and queue.next_attempt_at <= now()
        and (${organizationNumber} = '' or queue.organization_number = ${organizationNumber})
        and (
          not ${requireUnprofiled}
          or (
            queue.primary_sni_code <> ''
            and (
              not exists (
                select 1
                from company_directory_profiles profile
                where profile.country_code = queue.country_code
                  and regexp_replace(profile.organization_number, '[^0-9]', '', 'g') = queue.organization_number
              )
              or (
                ${pilotRetryPrefix} <> ''
                and queue.profile_id is not null
                and queue.last_error like ${`${pilotRetryPrefix}%`}
              )
            )
          )
        )
      order by
        case when not ${requireUnprofiled} and queue.profile_id is not null then 0 else 1 end,
        queue.first_seen_at asc, queue.organization_number asc
      for update skip locked
      -- Reserve one of the five slots only while due existing profiles are waiting.
      limit case when ${requireUnprofiled && !organizationNumber && limit > 1} and exists (
        select 1 from company_directory_discovery_queue backlog
        where backlog.state = 'pending_verify' and backlog.next_attempt_at <= now()
          and backlog.profile_id is not null
      ) then ${limit - 1}::int else ${limit}::int end
    )
    update company_directory_discovery_queue queue
    set state = 'processing',
        attempt_count = queue.attempt_count + 1,
        locked_at = now(),
        lock_token = ${token}::uuid
    from candidates
    where queue.id = candidates.id
    returning
      queue.id::text,
      queue.organization_number,
      queue.primary_sni_code,
      queue.provider,
      queue.source_fingerprint,
      queue.attempt_count,
      queue.lock_token::text
  `;

  return rows.map((row) => ({
    id: text(row.id),
    organizationNumber: normalizeOrganizationNumber(row.organization_number),
    primarySniCode: normalizePrimarySniCode(row.primary_sni_code),
    provider: safeProvider(row.provider),
    sourceFingerprint: text(row.source_fingerprint),
    attemptCount: Number(row.attempt_count) || 1,
    lockToken: text(row.lock_token),
  }));
}

async function restoreQueueLeaseAfterProfileUpsert(input: {
  id: string;
  lockToken: string;
  profileId: string;
  attemptCount: number;
  sourceFingerprint: string;
  primarySniCode: string;
  errorPrefix?: string;
}) {
  const sql = getSql();
  if (!sql) throw new Error("Database is not configured");
  const sourceChangedError = `${input.errorPrefix ?? ""}discovery source changed during processing`.slice(0, 1000);
  const rows = await sql`
    update company_directory_discovery_queue
    set state = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then 'processing'
          else 'pending_verify'
        end,
        profile_id = ${input.profileId}::uuid,
        attempt_count = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then attempt_count
          else 0
        end,
        locked_at = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then now()
          else null
        end,
        lock_token = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then ${input.lockToken}::uuid
          else null
        end,
        last_error = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then last_error
          else ${sourceChangedError}
        end,
        next_attempt_at = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then next_attempt_at
          else now()
        end
    where id = ${input.id}::uuid
      and profile_id = ${input.profileId}::uuid
      and attempt_count = ${input.attemptCount}
      and locked_at is null
      and lock_token is null
    returning (
      source_fingerprint = ${input.sourceFingerprint}
      and primary_sni_code = ${input.primarySniCode}
    ) as source_unchanged
  `;
  if (!rows[0]) {
    throw new Error("Directory queue lease changed during profile upsert");
  }
  if (rows[0].source_unchanged !== true) {
    throw new Error("Directory queue source changed during processing");
  }
}

async function completeQueueItem(input: {
  id: string;
  lockToken: string;
  state: string;
  profileId: string;
  sourceFingerprint: string;
  primarySniCode: string;
  attemptCount: number;
  errorPrefix?: string;
}) {
  const sql = getSql();
  if (!sql) return;
  const sourceChangedError = `${input.errorPrefix ?? ""}discovery source changed during processing`.slice(0, 1000);
  const rows = await sql`
    update company_directory_discovery_queue
    set state = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then ${input.state}
          else 'pending_verify'
        end,
        profile_id = ${input.profileId}::uuid,
        attempt_count = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then attempt_count
          else 0
        end,
        verified_at = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then now()
          else verified_at
        end,
        locked_at = null,
        lock_token = null,
        last_error = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then ''
          else ${sourceChangedError}
        end,
        next_attempt_at = now()
    where id = ${input.id}::uuid
      and lock_token = ${input.lockToken}::uuid
      and attempt_count = ${input.attemptCount}
    returning (
      source_fingerprint = ${input.sourceFingerprint}
      and primary_sni_code = ${input.primarySniCode}
    ) as source_unchanged
  `;
  if (!rows[0]) {
    throw new Error("Directory queue lease changed before completion");
  }
  if (rows[0].source_unchanged !== true) {
    throw new Error("Directory queue source changed during processing");
  }
}

async function failQueueItem(input: {
  id: string;
  lockToken: string;
  sourceFingerprint: string;
  primarySniCode: string;
  attemptCount: number;
  error: string;
  profileId?: string;
  errorPrefix?: string;
  deterministicNotFound?: boolean;
}) {
  const sql = getSql();
  if (!sql) return;
  const terminal = input.attemptCount >= MAX_ATTEMPTS;
  // Keep a missing-company response eligible for later source updates without rapid retries.
  const delayMinutes = terminal || input.deterministicNotFound
    ? 24 * 60
    : Math.min(360, 2 ** Math.max(0, input.attemptCount - 1));
  const profileId = text(input.profileId);
  const error = `${input.errorPrefix ?? ""}${input.error}`.slice(0, 1000);
  const sourceChangedError = `${input.errorPrefix ?? ""}discovery source changed during processing`.slice(0, 1000);
  const failedRows = await sql`
    update company_directory_discovery_queue
    set state = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then ${terminal ? "failed" : "pending_verify"}
          else 'pending_verify'
        end,
        attempt_count = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then attempt_count
          else 0
        end,
        profile_id = coalesce(nullif(${profileId}, '')::uuid, profile_id),
        locked_at = null,
        lock_token = null,
        last_error = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then ${error}
          else ${sourceChangedError}
        end,
        next_attempt_at = case
          when source_fingerprint = ${input.sourceFingerprint}
            and primary_sni_code = ${input.primarySniCode}
            then now() + (${delayMinutes}::text || ' minutes')::interval
          else now()
        end
    where id = ${input.id}::uuid
      and lock_token = ${input.lockToken}::uuid
      and attempt_count = ${input.attemptCount}
    returning profile_id::text,
      (
        source_fingerprint = ${input.sourceFingerprint}
        and primary_sni_code = ${input.primarySniCode}
      ) as source_unchanged
  `;
  const sourceUnchanged = failedRows[0]?.source_unchanged === true;
  if (!sourceUnchanged) return;
  const failedProfileId = text(failedRows[0]?.profile_id);
  if (!terminal || !failedProfileId) return;

  await sql`
    update company_directory_profiles
    set publication_status = 'review',
        updated_at = now()
    where id = ${failedProfileId}::uuid
      and publication_status = 'ready'
  `;
  await reassertTerminalQueueFailure({
    id: input.id,
    profileId: failedProfileId,
    attemptCount: input.attemptCount,
    sourceFingerprint: input.sourceFingerprint,
    error,
  });
}

async function requeueTargetedPilotItem(input: {
  id: string;
  lockToken: string;
  profileId: string;
  sourceFingerprint: string;
  primarySniCode: string;
  attemptCount: number;
  error: string;
  deterministicNotFound?: boolean;
}) {
  return failQueueItem({
    ...input,
    errorPrefix: "targeted pilot retry: ",
  });
}

async function targetedPilotProfileId(queueId: string, organizationNumber: string) {
  const sql = getSql();
  if (!sql) return "";
  const rows = await sql`
    select profile_id::text
    from company_directory_discovery_queue
    where id = ${queueId}::uuid
      and organization_number = ${organizationNumber}
      and profile_id is not null
    limit 1
  `;
  return text(rows[0]?.profile_id);
}

export async function processCompanyDirectoryDiscoveryQueue(limit?: number) {
  if (!getSql()) throw new Error("Database is not configured");
  if (!detailVerificationConfigured()) {
    throw new Error("Automatic discovery requires official detail verification and credentials");
  }
  await recoverStaleQueueLeases();

  const safeLimit = boundedInteger(
    limit ?? process.env.COMPANY_DIRECTORY_QUEUE_BATCH_SIZE,
    15,
    MAX_PROCESS_PER_RUN,
  );
  const claimed = await claimQueueBatch(safeLimit);

  let processed = 0;
  let published = 0;
  let blocked = 0;
  let errors = 0;
  const errorMessages: string[] = [];

  for (const item of claimed) {
    let itemProfileId = "";
    try {
      const verified = await verifyOfficialCompanyCandidate(
        seedCandidate(item.organizationNumber, `${item.provider}:discovery`, item.primarySniCode),
      );
      const result = await upsertCompanyDirectoryCandidate(verified);
      itemProfileId = result.profileId;
      await restoreQueueLeaseAfterProfileUpsert({
        id: item.id,
        lockToken: item.lockToken,
        profileId: result.profileId,
        attemptCount: item.attemptCount,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
      });
      await enrichCompanyDirectoryOfficialFactsForProfile(result.profileId);
      const autoPublication = result.publicationStatus === "ready"
        ? await autoPublishCompanyDirectoryProfileIfSafe(result.profileId)
        : null;
      if (
        autoPublication
        && !autoPublication.ok
        && !autoPublication.waitingForScb
        && autoPublication.code !== "unsafe"
        && autoPublication.code !== "low_confidence"
      ) {
        throw new Error(`Automatic publication requires retry (${autoPublication.code})`);
      }
      const publicationStatus = autoPublication?.ok ? "published" : result.publicationStatus;
      await completeQueueItem({
        id: item.id,
        lockToken: item.lockToken,
        state: publicationStatus,
        profileId: result.profileId,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
        attemptCount: item.attemptCount,
      });
      processed += 1;
      if (publicationStatus === "published") published += 1;
      if (result.blocked) blocked += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown queue processing error";
      await failQueueItem({
        id: item.id,
        lockToken: item.lockToken,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
        attemptCount: item.attemptCount,
        error: message,
        profileId: itemProfileId,
        deterministicNotFound: isBolagsverketOrganizationNotFoundError(error),
      });
      errors += 1;
      if (errorMessages.length < 8) errorMessages.push(`${item.organizationNumber}: ${message}`);
    }
  }

  return {
    claimed: claimed.length,
    processed,
    published,
    blocked,
    errors,
    errorSummary: errorMessages.join(" | "),
  };
}

async function requeueControlledBatchPilotItem(input: {
  id: string;
  lockToken: string;
  profileId: string;
  sourceFingerprint: string;
  primarySniCode: string;
  attemptCount: number;
  error: string;
  deterministicNotFound?: boolean;
}) {
  return failQueueItem({
    ...input,
    errorPrefix: "controlled batch pilot retry: ",
  });
}

export async function processNewCompanyDirectoryDiscoveryQueueCandidate(organizationNumber: unknown) {
  if (!getSql()) throw new Error("Database is not configured");
  if (!detailVerificationConfigured()) {
    throw new Error("Automatic discovery requires official detail verification and credentials");
  }

  const normalizedOrganizationNumber = normalizeOrganizationNumber(organizationNumber);
  if (normalizedOrganizationNumber.length !== 10) {
    throw new Error("A 10-digit organization number is required");
  }

  await recoverStaleQueueLeases();
  const claimed = await claimQueueBatch(1, {
    organizationNumber: normalizedOrganizationNumber,
    requireUnprofiled: true,
    pilotRetryPrefix: "targeted pilot retry:",
  });

  let processed = 0;
  let published = 0;
  let blocked = 0;
  let errors = 0;
  let profileId = "";
  const errorMessages: string[] = [];

  for (const item of claimed) {
    let itemProfileId = "";
    try {
      const verified = await verifyOfficialCompanyCandidate(
        seedCandidate(item.organizationNumber, `${item.provider}:discovery`, item.primarySniCode),
      );
      const result = await upsertCompanyDirectoryCandidate(verified);
      itemProfileId = result.profileId;
      await restoreQueueLeaseAfterProfileUpsert({
        id: item.id,
        lockToken: item.lockToken,
        profileId: result.profileId,
        attemptCount: item.attemptCount,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
        errorPrefix: "targeted pilot retry: ",
      });
      await enrichCompanyDirectoryOfficialFactsForProfile(result.profileId);
      await completeQueueItem({
        id: item.id,
        lockToken: item.lockToken,
        state: result.publicationStatus,
        profileId: result.profileId,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
        attemptCount: item.attemptCount,
        errorPrefix: "targeted pilot retry: ",
      });
      profileId = result.profileId;
      processed += 1;
      if (result.publicationStatus === "published") published += 1;
      if (result.blocked) blocked += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown queue processing error";
      const retryProfileId = itemProfileId || await targetedPilotProfileId(
        item.id,
        item.organizationNumber,
      );
      if (retryProfileId) {
        await requeueTargetedPilotItem({
          id: item.id,
          lockToken: item.lockToken,
          profileId: retryProfileId,
          sourceFingerprint: item.sourceFingerprint,
          primarySniCode: item.primarySniCode,
          attemptCount: item.attemptCount,
          error: message,
          deterministicNotFound: isBolagsverketOrganizationNotFoundError(error),
        });
      } else {
        await failQueueItem({
          id: item.id,
          lockToken: item.lockToken,
          sourceFingerprint: item.sourceFingerprint,
          primarySniCode: item.primarySniCode,
          attemptCount: item.attemptCount,
          error: message,
          deterministicNotFound: isBolagsverketOrganizationNotFoundError(error),
        });
      }
      errors += 1;
      errorMessages.push(`${item.organizationNumber}: ${message}`);
    }
  }

  return {
    organizationNumber: normalizedOrganizationNumber,
    profileId,
    claimed: claimed.length,
    processed,
    published,
    blocked,
    errors,
    errorSummary: errorMessages.join(" | "),
  };
}

export async function processNewCompanyDirectoryDiscoveryQueueBatch(limit?: number) {
  if (!getSql()) throw new Error("Database is not configured");
  if (!detailVerificationConfigured()) {
    throw new Error("Automatic discovery requires official detail verification and credentials");
  }

  const safeLimit = boundedInteger(limit, 5, 5);
  await recoverStaleQueueLeases();
  const claimed = await claimQueueBatch(safeLimit, {
    requireUnprofiled: true,
    pilotRetryPrefix: "controlled batch pilot retry:",
  });

  let processed = 0;
  let published = 0;
  let blocked = 0;
  let errors = 0;
  const errorMessages: string[] = [];

  for (const item of claimed) {
    let itemProfileId = "";
    try {
      const verified = await verifyOfficialCompanyCandidate(
        seedCandidate(item.organizationNumber, `${item.provider}:discovery`, item.primarySniCode),
      );
      const result = await upsertCompanyDirectoryCandidate(verified);
      itemProfileId = result.profileId;
      await restoreQueueLeaseAfterProfileUpsert({
        id: item.id,
        lockToken: item.lockToken,
        profileId: result.profileId,
        attemptCount: item.attemptCount,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
        errorPrefix: "controlled batch pilot retry: ",
      });
      await enrichCompanyDirectoryOfficialFactsForProfile(result.profileId);
      await completeQueueItem({
        id: item.id,
        lockToken: item.lockToken,
        state: result.publicationStatus,
        profileId: result.profileId,
        sourceFingerprint: item.sourceFingerprint,
        primarySniCode: item.primarySniCode,
        attemptCount: item.attemptCount,
        errorPrefix: "controlled batch pilot retry: ",
      });
      processed += 1;
      if (result.publicationStatus === "published") published += 1;
      if (result.blocked) blocked += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown queue processing error";
      const retryProfileId = itemProfileId || await targetedPilotProfileId(
        item.id,
        item.organizationNumber,
      );
      if (retryProfileId) {
        await requeueControlledBatchPilotItem({
          id: item.id,
          lockToken: item.lockToken,
          profileId: retryProfileId,
          sourceFingerprint: item.sourceFingerprint,
          primarySniCode: item.primarySniCode,
          attemptCount: item.attemptCount,
          error: message,
          deterministicNotFound: isBolagsverketOrganizationNotFoundError(error),
        });
      } else {
        await failQueueItem({
          id: item.id,
          lockToken: item.lockToken,
          sourceFingerprint: item.sourceFingerprint,
          primarySniCode: item.primarySniCode,
          attemptCount: item.attemptCount,
          error: message,
          deterministicNotFound: isBolagsverketOrganizationNotFoundError(error),
        });
      }
      errors += 1;
      if (errorMessages.length < 8) errorMessages.push(`${item.organizationNumber}: ${message}`);
    }
  }

  return {
    limit: safeLimit,
    claimed: claimed.length,
    processed,
    published,
    blocked,
    errors,
    errorSummary: errorMessages.join(" | "),
  };
}

export async function getCompanyDirectoryDiscoveryQueueSnapshot() {
  const sql = getSql();
  if (!sql) return { counts: {} as Record<string, number>, latestSnapshot: null };

  const [countRows, snapshotRows] = await Promise.all([
    sql`
      select state, count(*)::int as count
      from company_directory_discovery_queue
      group by state
    `,
    sql`
      select provider, source_url, fingerprint, status, discovered_count, accepted_count,
             first_seen_at, last_seen_at, completed_at, error_summary
      from company_directory_source_snapshots
      order by last_seen_at desc
      limit 1
    `,
  ]);

  const counts: Record<string, number> = {};
  for (const row of countRows) counts[text(row.state)] = Number(row.count) || 0;

  const row = snapshotRows[0];
  return {
    counts,
    latestSnapshot: row ? {
      provider: text(row.provider),
      sourceUrl: text(row.source_url),
      fingerprint: text(row.fingerprint),
      status: text(row.status),
      discovered: Number(row.discovered_count) || 0,
      accepted: Number(row.accepted_count) || 0,
      firstSeenAt: text(row.first_seen_at),
      lastSeenAt: text(row.last_seen_at),
      completedAt: text(row.completed_at),
      errorSummary: text(row.error_summary),
    } : null,
  };
}