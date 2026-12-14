import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { businessEmailDomainKind, validBusinessEmail } from "@/lib/company-directory-claim-email";
import {
  DIRECTORY_PILOT_LOCATIONS,
  DIRECTORY_PILOT_MUNICIPALITY_TOKENS,
} from "@/lib/company-directory-policy";
import { getSql } from "@/lib/db/server";
import {
  isValidMarketplaceGuestToken,
  normalizeMarketplaceRecipientEmail,
  suppressMarketplaceGuestRecipientIdentity,
} from "@/lib/marketplace-guest-opt-out-core";
import { isQuoteRequestOpenForMatchingOrDelivery } from "@/lib/quote-request-lifecycle";
import {
  marketplaceGuestInvitationEmailConfigured,
  sendMarketplaceGuestInvitationEmail,
} from "@/features/email/marketplace-guest-invitation-email";

export { normalizeMarketplaceRecipientEmail } from "@/lib/marketplace-guest-opt-out-core";

const GUEST_INVITATION_TTL_DAYS = 7;
const ACTIVE_INVITATION_STATUSES = new Set(["pending", "sending", "sent", "viewed", "responded"]);
const AUTHORITY_GUARDED_INVITATION_STATUSES = new Set(["pending", "sending", "sent", "viewed", "delivery_failed", "delivery_uncertain"]);
const PILOT_LOCATION_CSV = DIRECTORY_PILOT_LOCATIONS.join(",");
const PILOT_MUNICIPALITY_CSV = DIRECTORY_PILOT_MUNICIPALITY_TOKENS.join(",");
const REDACTED_CONTACT = "[…]";
export async function readCurrentInvitationAuthorityState(
  sql: NonNullable<ReturnType<typeof getSql>>,
  invitationId: string,
  tokenHash: string,
) {
  const rows = await sql`
    select
      invitation.status,
      invitation.dispatch_token::text as dispatch_token,
      exists (
        select 1
        from marketplace_outreach_suppressions suppression
        where suppression.email_normalized = lower(btrim(invitation.recipient_email))
      ) as recipient_suppressed,
      exists (
        select 1
        from company_directory_official_facts authority_facts
        join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_facts.profile_id
        where authority_facts.profile_id = profile.id
          and authority_facts.source_payload_hash <> ''
          and authority_facts.last_synced_at >= profile.last_synced_at
          and authority_facts.deregistration_date is null
          and authority_facts.advertising_blocked is false
          and (
            case
              when jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                then jsonb_array_length(authority_facts.ongoing_procedures)
              else 1
            end
          ) = 0
          and authority_scb.source_payload_hash <> ''
          and authority_scb.last_synced_at >= now() - interval '7 days'
          and authority_scb.last_synced_at >= profile.last_synced_at
          and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = profile.updated_at::text
          and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
          and jsonb_typeof(authority_scb.conflicts) = 'array'
          and jsonb_array_length(authority_scb.conflicts) = 0
          and jsonb_typeof(authority_scb.workplaces) = 'array'
          and jsonb_array_length(authority_scb.workplaces) = 1
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
          and (
            translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
            or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
          )
      ) as has_current_authority
    from marketplace_quote_invitations invitation
    join company_directory_profiles profile on profile.id = invitation.profile_id
    where invitation.id = ${invitationId}::uuid
      and invitation.token_hash = ${tokenHash}
    limit 1
  `;
  return rows[0] ?? null;
}

const ADDRESS_DIACRITIC_EQUIVALENTS: Record<string, string> = {
  a: "aàáâãäåāăąǎǟǡǻȁȃȧḁạảấầẩẫậắằẳẵặ",
  b: "bḃḅḇ",
  c: "cçćĉċčḉ",
  d: "dďḋḍḏḑḓ",
  e: "eèéêëēĕėęěȅȇȩḕḗḙḛḝẹẻẽếềểễệ",
  f: "fḟ",
  g: "gĝğġģǧǵḡ",
  h: "hĥȟḣḥḧḩḫẖ",
  i: "iìíîïĩīĭįǐȉȋḭḯỉị",
  j: "jĵǰ",
  k: "kķǩḱḳḵ",
  l: "lĺļľḷḹḻḽ",
  m: "mḿṁṃ",
  n: "nñńņňǹṅṇṉṋ",
  o: "oòóôõöōŏőơǒǫǭȍȏȫȭȯȱṍṏṑṓọỏốồổỗộớờởỡợ",
  p: "pṕṗ",
  q: "q",
  r: "rŕŗřȑȓṙṛṝṟ",
  s: "sśŝşšșṡṣṥṧṩ",
  t: "tţťțṫṭṯṱẗ",
  u: "uùúûüũūŭůűųưǔǖǘǚǜȕȗṳṵṷṹṻụủứừửữự",
  v: "vṽṿ",
  w: "wŵẁẃẅẇẉẘ",
  x: "xẋẍ",
  y: "yýÿŷȳẏẙỳỵỷỹ",
  z: "zźżžẑẓẕ",
};

export type MarketplaceGuestQuoteView = {
  invitationId: string;
  status: string;
  expiresAt: string;
  companyName: string;
  profileSlug: string;
  quoteReferenceId: string;
  category: string;
  serviceType: string;
  city: string;
  postalCode: string;
  description: string;
  preferredDate: string;
  offer: null | {
    priceKind: string;
    currency: string;
    amountMinor: number;
    availableDate: string;
    companyNote: string;
    submittedAt: string;
  };
};

export function isMarketplaceBusinessRecipientEmail(value: string) {
  const normalized = normalizeMarketplaceRecipientEmail(value);
  return validBusinessEmail(normalized) && businessEmailDomainKind(normalized) === "business_domain";
}

export function createMarketplaceGuestToken() {
  return randomBytes(32).toString("base64url");
}

export function hashMarketplaceGuestToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactLiteral(value: string, literal: string) {
  const normalized = literal.trim();
  if (!normalized) return value;
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])${escapeRegExp(normalized)}(?=$|[^\\p{L}\\p{N}])`,
    "giu",
  );
  return value.replace(pattern, (_match, prefix: string) => `${prefix}${REDACTED_CONTACT}`);
}

function addressLetterPattern(value: string) {
  const folded = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("sv-SE");
  const variants = ADDRESS_DIACRITIC_EQUIVALENTS[folded];
  return variants
    ? `[${variants}]\\p{M}*`
    : `${escapeRegExp(value)}\\p{M}*`;
}

function isAddressWordChar(value: string) {
  return /[\p{L}\p{N}]/u.test(value);
}

function isSingleLetterHouseSuffix(chars: string[], index: number) {
  const current = chars[index] ?? "";
  const previous = chars[index - 1] ?? "";
  const next = chars[index + 1] ?? "";
  return /\p{L}/u.test(current)
    && /\d/u.test(previous)
    && (!next || !isAddressWordChar(next));
}

function buildKnownStreetAddressPattern(addressLine1: string) {
  const normalized = addressLine1
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  if (!normalized) return "";

  const chars = Array.from(normalized);
  let pattern = "";
  for (let index = 0; index < chars.length; index += 1) {
    const current = chars[index];
    if (/\s/u.test(current)) {
      const nextIndex = index + 1;
      const next = chars[nextIndex] ?? "";
      const previous = chars[index - 1] ?? "";
      const afterNext = chars[nextIndex + 1] ?? "";
      const optionalHouseSuffixSpace = /\d/u.test(previous)
        && /\p{L}/u.test(next)
        && (!afterNext || !isAddressWordChar(afterNext));
      pattern += optionalHouseSuffixSpace ? "\\s*" : "\\s+";
      continue;
    }

    if (isSingleLetterHouseSuffix(chars, index)) pattern += "\\s*";
    pattern += /\p{L}/u.test(current)
      ? addressLetterPattern(current)
      : escapeRegExp(current);
  }
  return pattern;
}

function redactKnownStreetAddress(value: string, addressLine1: string) {
  const pattern = buildKnownStreetAddressPattern(addressLine1);
  if (!pattern) return value;
  const matcher = new RegExp(
    `(^|[^\\p{L}\\p{N}])${pattern}(?=$|[^\\p{L}\\p{N}])`,
    "giu",
  );
  return value.replace(matcher, (_match, prefix: string) => `${prefix}${REDACTED_CONTACT}`);
}

function redactEmailCandidates(value: string, replacement = REDACTED_CONTACT) {
  return value.replace(
    /[^\s<>()@,;:"']+@[^\s<>()@,;:"']+\.[^\s<>()@,;:"']+/gu,
    replacement,
  );
}

function redactKnownPhone(value: string, phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7) return value;

  const variants = new Set([digits]);
  if (digits.startsWith("0046") && digits.length > 10) variants.add(`0${digits.slice(4)}`);
  if (digits.startsWith("46") && digits.length > 8) variants.add(`0${digits.slice(2)}`);

  let redacted = value;
  for (const variant of variants) {
    const flexible = variant.split("").map(escapeRegExp).join("[\\s().-]*");
    redacted = redacted.replace(new RegExp(`(?<!\\d)${flexible}(?!\\d)`, "g"), REDACTED_CONTACT);
  }
  return redacted;
}

function redactPhoneCandidates(value: string) {
  return value.replace(
    /(?<![\p{L}\p{N}])(?:\+\d{1,3}|00\d{1,3}|0)(?:[\s().-]*\d){6,14}(?!\d)/gu,
    (candidate) => {
      const digits = candidate.replace(/\D/g, "");
      return digits.length >= 7 && digits.length <= 15 ? REDACTED_CONTACT : candidate;
    },
  );
}

export function redactMarketplaceGuestDescription(
  description: unknown,
  contact: { name?: unknown; email?: unknown; phone?: unknown; addressLine1?: unknown },
) {
  let redacted = String(description ?? "");
  const email = String(contact.email ?? "").trim();
  const phone = String(contact.phone ?? "").trim();
  const fullName = String(contact.name ?? "").trim();
  const addressLine1 = String(contact.addressLine1 ?? "").trim();

  if (addressLine1) redacted = redactKnownStreetAddress(redacted, addressLine1);

  if (email) redacted = redactLiteral(redacted, email);
  redacted = redactEmailCandidates(redacted);

  if (phone) {
    redacted = redactLiteral(redacted, phone);
    redacted = redactKnownPhone(redacted, phone);
  }
  redacted = redactPhoneCandidates(redacted);

  if (fullName) {
    redacted = redactLiteral(redacted, fullName);
    const nameParts = fullName.split(/\s+/).filter(Boolean);
    for (const part of nameParts) redacted = redactLiteral(redacted, part);
  }

  return redacted.replace(/[ \t]{2,}/g, " ").trim();
}

export function buildMarketplaceGuestQuoteView(
  row: Record<string, unknown>,
  expiresAt: string,
  expired: boolean,
): MarketplaceGuestQuoteView {
  const hasOffer = Boolean(row.price_kind);
  return {
    invitationId: String(row.invitation_id),
    status: expired && !["responded", "suppressed"].includes(String(row.status)) ? "expired" : String(row.status),
    expiresAt,
    companyName: String(row.display_name),
    profileSlug: String(row.public_slug),
    quoteReferenceId: String(row.reference_id),
    category: String(row.category),
    serviceType: String(row.service_type),
    city: String(row.city),
    postalCode: String(row.postal_code ?? ""),
    description: redactMarketplaceGuestDescription(row.description, {
      name: row.contact_name,
      email: row.contact_email,
      phone: row.contact_phone,
      addressLine1: row.customer_address_line1,
    }),
    preferredDate: String(row.preferred_date ?? ""),
    offer: hasOffer ? {
      priceKind: String(row.price_kind),
      currency: String(row.currency),
      amountMinor: Number(row.amount_minor ?? 0),
      availableDate: String(row.available_date ?? ""),
      companyNote: String(row.company_note ?? ""),
      submittedAt: String(row.submitted_at),
    } : null,
  };
}

function safeProviderMessage(value: unknown) {
  const message = String(value ?? "").slice(0, 240);
  return redactEmailCandidates(message, "[redacted-email]");
}

function databaseErrorDetails(error: unknown) {
  if (!error || typeof error !== "object") {
    return { code: "", message: String(error ?? "") };
  }
  const candidate = error as { code?: unknown; message?: unknown };
  return {
    code: String(candidate.code ?? ""),
    message: String(candidate.message ?? ""),
  };
}

function validToken(token: string) {
  return isValidMarketplaceGuestToken(token);
}

function boundedScore(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

function boundedWave(value: unknown) {
  return Number(value) === 2 ? 2 : 1;
}

function safeReasons(value: unknown) {
  if (!Array.isArray(value)) return ["admin_selected"];
  return value
    .map((item) => String(item ?? "").trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 8);
}

export async function sendMarketplaceGuestQuoteInvitation(input: {
  quoteRequestId: string;
  profileId: string;
  recipientEmail: string;
  adminUserId: string;
  baseUrl: string;
  wave?: number;
  matchScore?: number;
  matchReasons?: string[];
}) {
  const sql = getSql();
  if (!sql) return { ok: false as const, code: "database" };

  const recipientEmail = normalizeMarketplaceRecipientEmail(input.recipientEmail);
  if (!isMarketplaceBusinessRecipientEmail(recipientEmail)) {
    return { ok: false as const, code: "business_email_required" };
  }

  const rows = await sql`
    select
      q.id::text as quote_request_id,
      q.reference_id,
      q.category,
      q.service_type,
      q.city,
      q.preferred_date,
      q.status as quote_status,
      q.consent_accepted,
      p.id::text as profile_id,
      p.public_slug,
      p.display_name,
      p.publication_status,
      p.is_active,
      p.privacy_blocked,
      p.organization_kind,
      p.claimed_workspace_id::text as claimed_workspace_id,
      exists (
        select 1
        from company_directory_official_facts authority_facts
        join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_facts.profile_id
        where authority_facts.profile_id = p.id
          and authority_facts.source_payload_hash <> ''
          and authority_facts.last_synced_at >= p.last_synced_at
          and authority_facts.deregistration_date is null
          and authority_facts.advertising_blocked is false
          and (
            case
              when jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                then jsonb_array_length(authority_facts.ongoing_procedures)
              else 1
            end
          ) = 0
          and authority_scb.source_payload_hash <> ''
          and authority_scb.last_synced_at >= now() - interval '7 days'
          and authority_scb.last_synced_at >= p.last_synced_at
          and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = p.updated_at::text
          and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
          and jsonb_typeof(authority_scb.conflicts) = 'array'
          and jsonb_array_length(authority_scb.conflicts) = 0
          and jsonb_typeof(authority_scb.workplaces) = 'array'
          and jsonb_array_length(authority_scb.workplaces) = 1
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
          and (
            translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
            or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
          )
      ) as has_current_authority
    from quote_requests q
    join company_directory_profiles p on p.id = ${input.profileId}::uuid
    where q.id = ${input.quoteRequestId}::uuid
    limit 1
  `;
  const row = rows[0];
  if (!row) return { ok: false as const, code: "not_found" };

  if (!isQuoteRequestOpenForMatchingOrDelivery(String(row.quote_status))) {
    return { ok: false as const, code: "quote_closed" };
  }
  if (!Boolean(row.consent_accepted)) {
    return { ok: false as const, code: "consent_required" };
  }
  if (
    String(row.publication_status) !== "published"
    || !Boolean(row.is_active)
    || Boolean(row.privacy_blocked)
    || String(row.organization_kind) !== "juridical_person"
    || Boolean(row.claimed_workspace_id)
    || !Boolean(row.has_current_authority)
  ) {
    return { ok: false as const, code: "profile_ineligible" };
  }

  const suppressionRows = await sql`
    select id
    from marketplace_outreach_suppressions
    where email_normalized = ${recipientEmail}
    limit 1
  `;
  if (suppressionRows[0]) return { ok: false as const, code: "suppressed" };

  const existingRows = await sql`
    select
      id::text,
      status,
      (status in ('sending', 'pending') and updated_at <= now() - interval '5 minutes') as stale_reservation
    from marketplace_quote_invitations
    where quote_request_id = ${input.quoteRequestId}::uuid
      and profile_id = ${input.profileId}::uuid
    limit 1
  `;
  const existing = existingRows[0];
  const staleReservation = Boolean(existing?.stale_reservation);
  if (existing && ACTIVE_INVITATION_STATUSES.has(String(existing.status)) && !staleReservation) {
    return { ok: false as const, code: "already_invited" };
  }
  if (existing && String(existing.status) === "suppressed") {
    return { ok: false as const, code: "suppressed" };
  }
  // A cancelled invitation may have an emailed opt-out credential that must stay
  // stable. Reusing this row would overwrite that credential, so fail closed.
  if (existing && String(existing.status) === "cancelled") {
    return { ok: false as const, code: "already_invited" };
  }

  const token = createMarketplaceGuestToken();
  const tokenHash = hashMarketplaceGuestToken(token);
  const dispatchToken = randomUUID();
  const expiresAt = new Date(Date.now() + GUEST_INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const matchScore = boundedScore(input.matchScore);
  const wave = boundedWave(input.wave);
  const matchReasons = safeReasons(input.matchReasons);

  let invitationId = "";
  try {
    if (existing) {
      const updated = await sql`
        update marketplace_quote_invitations
        set recipient_email = ${recipientEmail},
            token_hash = ${tokenHash},
            opt_out_token_hash = ${tokenHash},
            dispatch_token = ${dispatchToken}::uuid,
            status = 'sending',
            wave = ${wave},
            match_score = ${matchScore},
            match_reasons = ${JSON.stringify(matchReasons)}::jsonb,
            contact_basis = 'manual_business_contact',
            expires_at = ${expiresAt}::timestamptz,
            sent_at = null,
            viewed_at = null,
            responded_at = null,
            declined_at = null,
            provider_message_id = '',
            created_by_admin_user_id = ${input.adminUserId},
            updated_at = now()
        where id = ${String(existing.id)}::uuid
          and (
            status in ('delivery_failed', 'expired', 'declined')
            or (status in ('sending', 'pending') and updated_at <= now() - interval '5 minutes')
          )
        returning id::text
      `;
      invitationId = String(updated[0]?.id ?? "");
    } else {
      const inserted = await sql`
        insert into marketplace_quote_invitations (
          quote_request_id, profile_id, recipient_email, token_hash, opt_out_token_hash,
          dispatch_token, status, wave, match_score, match_reasons, contact_basis,
          expires_at, created_by_admin_user_id
        ) values (
          ${input.quoteRequestId}::uuid, ${input.profileId}::uuid, ${recipientEmail},
          ${tokenHash}, ${tokenHash}, ${dispatchToken}::uuid, 'sending', ${wave},
          ${matchScore}, ${JSON.stringify(matchReasons)}::jsonb,
          'manual_business_contact', ${expiresAt}::timestamptz, ${input.adminUserId}
        )
        on conflict (quote_request_id, profile_id) do nothing
        returning id::text
      `;
      invitationId = String(inserted[0]?.id ?? "");
    }
  } catch (error) {
    const details = databaseErrorDetails(error);
    if (details.code === "23514" && details.message.includes("marketplace_outreach_paused")) {
      return { ok: false as const, code: "outreach_paused" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_quote_held")) {
      return { ok: false as const, code: "quote_held" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_recipient_not_allowlisted")) {
      return { ok: false as const, code: "recipient_not_allowlisted" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_recipient_suppressed")) {
      return { ok: false as const, code: "suppressed" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_quote_closed")) {
      return { ok: false as const, code: "quote_closed" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_consent_required")) {
      return { ok: false as const, code: "consent_required" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_profile_ineligible")) {
      return { ok: false as const, code: "profile_ineligible" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_dispatch_token_required")) {
      return { ok: false as const, code: "conflict" };
    }
    throw error;
  }
  if (!invitationId) return { ok: false as const, code: existing ? "conflict" : "already_invited" };

  // Missing provider configuration is a definite pre-provider failure. Record it
  // before crossing the durable sending -> pending provider-claim boundary so it
  // stays safely retryable after configuration is fixed.
  if (!marketplaceGuestInvitationEmailConfigured()) {
    try {
      await sql`
        update marketplace_quote_invitations
        set status = 'delivery_failed', dispatch_token = null, updated_at = now()
        where id = ${invitationId}::uuid
          and status = 'sending'
          and dispatch_token = ${dispatchToken}::uuid
      `;
    } catch (error) {
      console.error("Failed to record marketplace guest invitation configuration failure", { invitationId, error });
    }
    return { ok: false as const, code: "email_configuration" };
  }

  // Atomically claim provider dispatch. Migration 0050 makes this sending ->
  // pending transition acquire the same normalized-email advisory lock as a
  // permanent opt-out. The same claim also rechecks SCB/Official Facts marketing
  // permission, so auto and direct-admin invitations fail closed immediately
  // before provider delivery unless advertising_blocked is explicitly false.
  // dispatch_token is also a lease token: only this attempt may complete or fail
  // the row after a stale reservation has been reclaimed.
  const claimDispatch = () => sql`
      update marketplace_quote_invitations invitation
      set status = 'pending', updated_at = now()
      where invitation.id = ${invitationId}::uuid
        and invitation.status = 'sending'
        and invitation.dispatch_token = ${dispatchToken}::uuid
        and not exists (
          select 1
          from marketplace_outreach_suppressions suppression
          where suppression.email_normalized = lower(btrim(invitation.recipient_email))
        )
        and exists (
          select 1
          from company_directory_official_facts facts
          join company_directory_profiles p on p.id = facts.profile_id
          join company_directory_scb_enrichment authority_scb on authority_scb.profile_id = facts.profile_id
          where facts.profile_id = invitation.profile_id
            and p.publication_status = 'published'
            and p.is_active = true
            and p.privacy_blocked = false
            and p.organization_kind = 'juridical_person'
            and p.claimed_workspace_id is null
            and facts.source_payload_hash <> ''
            and facts.last_synced_at >= p.last_synced_at
            and facts.deregistration_date is null
            and facts.advertising_blocked is false
            and (
              case
                when jsonb_typeof(facts.ongoing_procedures) = 'array'
                  then jsonb_array_length(facts.ongoing_procedures)
                else 1
              end
            ) = 0
            and authority_scb.source_payload_hash <> ''
            and authority_scb.last_synced_at >= now() - interval '7 days'
            and authority_scb.last_synced_at >= p.last_synced_at
            and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = p.updated_at::text
            and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = facts.last_synced_at::text
            and jsonb_typeof(authority_scb.conflicts) = 'array'
            and jsonb_array_length(authority_scb.conflicts) = 0
            and jsonb_typeof(authority_scb.workplaces) = 'array'
            and jsonb_array_length(authority_scb.workplaces) = 1
            and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
            and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
            and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
            and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
            and (
              translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
              or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
            )
        )
      returning invitation.id::text
    `;
  let dispatchRows;
  try {
    dispatchRows = await claimDispatch();
  } catch (error) {
    const details = databaseErrorDetails(error);
    if (details.code === "23514" && details.message.includes("marketplace_outreach_paused")) {
      return { ok: false as const, code: "outreach_paused" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_quote_held")) {
      return { ok: false as const, code: "quote_held" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_recipient_not_allowlisted")) {
      return { ok: false as const, code: "recipient_not_allowlisted" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_recipient_suppressed")) {
      return { ok: false as const, code: "suppressed" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_quote_closed")) {
      return { ok: false as const, code: "quote_closed" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_consent_required")) {
      return { ok: false as const, code: "consent_required" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_profile_ineligible")) {
      return { ok: false as const, code: "profile_ineligible" };
    }
    if (details.code === "23514" && details.message.includes("marketplace_dispatch_token_required")) {
      return { ok: false as const, code: "conflict" };
    }
    throw error;
  }
  if (!dispatchRows[0]?.id) {
    try {
      await sql`
        update marketplace_quote_invitations invitation
        set status = 'delivery_failed',
            dispatch_token = null,
            updated_at = now()
        where invitation.id = ${invitationId}::uuid
          and invitation.status = 'sending'
          and invitation.dispatch_token = ${dispatchToken}::uuid
          and not exists (
            select 1
            from marketplace_outreach_suppressions suppression
            where suppression.email_normalized = lower(btrim(invitation.recipient_email))
          )
          and not exists (
            select 1
            from company_directory_official_facts facts
            where facts.profile_id = invitation.profile_id
              and facts.advertising_blocked is false
          )
      `;
    } catch (error) {
      console.error("Failed to release Marketplace invitation after advertising permission check", { invitationId, error });
    }

    const stateRows = await sql`
      select
        invitation.status,
        exists (
        select 1
        from company_directory_official_facts authority_facts
        join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_facts.profile_id
        where authority_facts.profile_id = profile.id
          and authority_facts.source_payload_hash <> ''
          and authority_facts.last_synced_at >= profile.last_synced_at
          and authority_facts.deregistration_date is null
          and authority_facts.advertising_blocked is false
          and (
            case
              when jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                then jsonb_array_length(authority_facts.ongoing_procedures)
              else 1
            end
          ) = 0
          and authority_scb.source_payload_hash <> ''
          and authority_scb.last_synced_at >= now() - interval '7 days'
          and authority_scb.last_synced_at >= profile.last_synced_at
          and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = profile.updated_at::text
          and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
          and jsonb_typeof(authority_scb.conflicts) = 'array'
          and jsonb_array_length(authority_scb.conflicts) = 0
          and jsonb_typeof(authority_scb.workplaces) = 'array'
          and jsonb_array_length(authority_scb.workplaces) = 1
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
          and (
            translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
            or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
          )
      )
          as has_current_authority
      from marketplace_quote_invitations invitation
      join company_directory_profiles profile on profile.id = invitation.profile_id
      where invitation.id = ${invitationId}::uuid
      limit 1
    `;
    if (!Boolean(stateRows[0]?.has_current_authority)) {
      const [, , , cancelledRows] = await sql.transaction((txn) => [
        txn`
          select profile.id
          from marketplace_quote_invitations invitation
          join company_directory_profiles profile on profile.id = invitation.profile_id
          where invitation.id = ${invitationId}::uuid
          for update of profile
        `,
        txn`
          select facts.profile_id
          from marketplace_quote_invitations invitation
          join company_directory_official_facts facts on facts.profile_id = invitation.profile_id
          where invitation.id = ${invitationId}::uuid
          for update of facts
        `,
        txn`
          select scb.profile_id
          from marketplace_quote_invitations invitation
          join company_directory_scb_enrichment scb on scb.profile_id = invitation.profile_id
          where invitation.id = ${invitationId}::uuid
          for update of scb
        `,
        txn`
        update marketplace_quote_invitations invitation
        set status = 'cancelled',
            token_hash = encode(digest(invitation.id::text || ':' || gen_random_uuid()::text, 'sha256'), 'hex'),
            dispatch_token = null,
            provider_claimed_at = null,
            updated_at = now()
        where invitation.id = ${invitationId}::uuid
          and invitation.status in ('pending', 'sending', 'sent', 'viewed', 'delivery_failed', 'delivery_uncertain')
        and exists (
          select 1
          from company_directory_profiles authority_profile
          left join company_directory_official_facts authority_facts
            on authority_facts.profile_id = authority_profile.id
          left join company_directory_scb_enrichment authority_scb
            on authority_scb.profile_id = authority_profile.id
          where authority_profile.id = invitation.profile_id
            and (
              authority_profile.publication_status is distinct from 'published'
              or authority_profile.is_active is not true
              or authority_profile.privacy_blocked is true
              or authority_profile.organization_kind is distinct from 'juridical_person'
              or authority_profile.claimed_workspace_id is not null
              or (
                authority_facts.source_payload_hash <> ''
                and authority_facts.last_synced_at >= authority_profile.last_synced_at
                and (
                  authority_facts.deregistration_date is not null
                  or authority_facts.advertising_blocked is true
                  or (
                    jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                    and jsonb_array_length(authority_facts.ongoing_procedures) > 0
                  )
                )
              )
              or (
                authority_facts.source_payload_hash <> ''
                and authority_facts.last_synced_at >= authority_profile.last_synced_at
                and authority_scb.source_payload_hash <> ''
                and authority_scb.last_synced_at >= now() - interval '7 days'
                and authority_scb.last_synced_at >= authority_profile.last_synced_at
                and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = authority_profile.updated_at::text
                and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
                and (
                  (
                    jsonb_typeof(authority_scb.conflicts) = 'array'
                    and jsonb_array_length(authority_scb.conflicts) > 0
                  )
                  or (
                    jsonb_typeof(authority_scb.conflicts) = 'array'
                    and jsonb_array_length(authority_scb.conflicts) = 0
                    and jsonb_typeof(authority_scb.workplaces) = 'array'
                    and jsonb_array_length(authority_scb.workplaces) = 1
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
                    and not (
                      translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
                      or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
                    )
                  )
                )
              )
            )
        )
        returning invitation.id::text
        `,
      ]);
      if (cancelledRows[0]?.id) {
        return { ok: false as const, code: "profile_ineligible" };
      }

      const currentState = await readCurrentInvitationAuthorityState(sql, invitationId, tokenHash);
      if (!currentState || !Boolean(currentState.has_current_authority)) {
        try {
          await sql`
            update marketplace_quote_invitations invitation
            set status = 'delivery_failed',
                dispatch_token = null,
                updated_at = now()
            where invitation.id = ${invitationId}::uuid
              and invitation.status = 'sending'
              and invitation.dispatch_token = ${dispatchToken}::uuid
          `;
        } catch (error) {
          console.error("Failed to release Marketplace invitation after temporary authority failure", { invitationId, error });
        }
        return { ok: false as const, code: "profile_ineligible" };
      }
      if (Boolean(currentState.recipient_suppressed) || String(currentState.status) === "suppressed") {
        return { ok: false as const, code: "suppressed" };
      }
      if (String(currentState.status) !== "sending" || String(currentState.dispatch_token ?? "") !== dispatchToken) {
        return { ok: false as const, code: "conflict" };
      }

      // The pre-lock authority snapshot was stale and authority was restored
      // before cancellation. Retry the same fail-closed dispatch claim once,
      // but only after proving the invitation is still this attempt's sending lease.
      try {
        dispatchRows = await claimDispatch();
      } catch (error) {
        const details = databaseErrorDetails(error);
        if (details.code === "23514" && details.message.includes("marketplace_outreach_paused")) {
          return { ok: false as const, code: "outreach_paused" };
        }
        if (details.code === "23514" && details.message.includes("marketplace_recipient_suppressed")) {
          return { ok: false as const, code: "suppressed" };
        }
        if (details.code === "23514" && details.message.includes("marketplace_quote_closed")) {
          return { ok: false as const, code: "quote_closed" };
        }
        if (details.code === "23514" && details.message.includes("marketplace_consent_required")) {
          return { ok: false as const, code: "consent_required" };
        }
        if (details.code === "23514" && details.message.includes("marketplace_profile_ineligible")) {
          return { ok: false as const, code: "profile_ineligible" };
        }
        if (details.code === "23514" && details.message.includes("marketplace_dispatch_token_required")) {
          return { ok: false as const, code: "conflict" };
        }
        throw error;
      }
      if (!dispatchRows[0]?.id) {
        const retryState = await readCurrentInvitationAuthorityState(sql, invitationId, tokenHash);
        if (Boolean(retryState?.recipient_suppressed) || String(retryState?.status) === "suppressed") {
          return { ok: false as const, code: "suppressed" };
        }
        try {
          await sql`
            update marketplace_quote_invitations invitation
            set status = 'delivery_failed',
                dispatch_token = null,
                updated_at = now()
            where invitation.id = ${invitationId}::uuid
              and invitation.status = 'sending'
              and invitation.dispatch_token = ${dispatchToken}::uuid
          `;
        } catch (error) {
          console.error("Failed to release Marketplace invitation after retried claim failure", { invitationId, error });
        }
        return {
          ok: false as const,
          code: retryState && !Boolean(retryState.has_current_authority) ? "profile_ineligible" : "conflict",
        };
      }
    } else {
      const currentState = await readCurrentInvitationAuthorityState(sql, invitationId, tokenHash);
      if (Boolean(currentState?.recipient_suppressed) || String(currentState?.status) === "suppressed") {
        return { ok: false as const, code: "suppressed" };
      }
      try {
        await sql`
          update marketplace_quote_invitations invitation
          set status = 'delivery_failed',
              dispatch_token = null,
              updated_at = now()
          where invitation.id = ${invitationId}::uuid
            and invitation.status = 'sending'
            and invitation.dispatch_token = ${dispatchToken}::uuid
        `;
      } catch (error) {
        console.error("Failed to release Marketplace invitation after claim failure", { invitationId, error });
      }
      return {
        ok: false as const,
        code: currentState && !Boolean(currentState.has_current_authority) ? "profile_ineligible" : "conflict",
      };
    }
  }

  const baseUrl = input.baseUrl.replace(/\/$/, "");
  const replyUrl = `${baseUrl}/offert/svara/${encodeURIComponent(token)}`;
  const optOutUrl = `${replyUrl}/avregistrera`;
  const delivery = await sendMarketplaceGuestInvitationEmail({
    recipientEmail,
    companyName: String(row.display_name),
    quoteReferenceId: String(row.reference_id),
    category: String(row.category),
    serviceType: String(row.service_type),
    city: String(row.city),
    preferredDate: String(row.preferred_date ?? ""),
    replyUrl,
    optOutUrl,
    idempotencyKey: dispatchToken,
  });

  if (!delivery.ok) {
    console.error("Marketplace guest invitation delivery failed", {
      invitationId,
      code: delivery.code,
      providerMessage: "message" in delivery ? safeProviderMessage(delivery.message) : "",
    });
    try {
      await sql`
        update marketplace_quote_invitations invitation
        set status = case
              when exists (
                select 1 from marketplace_outreach_suppressions suppression
                where suppression.email_normalized = lower(btrim(invitation.recipient_email))
              ) then 'suppressed'
              else 'delivery_failed'
            end,
            updated_at = now()
        where invitation.id = ${invitationId}::uuid
          and invitation.status = 'pending'
          and invitation.dispatch_token = ${dispatchToken}::uuid
      `;
    } catch (error) {
      console.error("Failed to record marketplace guest invitation delivery failure", { invitationId, error });
    }
    return { ok: false as const, code: `email_${delivery.code}` };
  }

  let sentStatusRecorded = false;
  try {
    const sentRows = await sql`
      update marketplace_quote_invitations invitation
      set status = case
            when exists (
              select 1 from marketplace_outreach_suppressions suppression
              where suppression.email_normalized = lower(btrim(invitation.recipient_email))
            ) then 'suppressed'
            else 'sent'
          end,
          sent_at = now(),
          provider_message_id = ${delivery.providerMessageId ?? ""},
          updated_at = now()
      where invitation.id = ${invitationId}::uuid
        and invitation.status = 'pending'
        and invitation.dispatch_token = ${dispatchToken}::uuid
      returning id::text
    `;
    sentStatusRecorded = Boolean(sentRows[0]?.id);
    if (!sentStatusRecorded) {
      console.error("Marketplace guest invitation was delivered but sent status was not updated", { invitationId });
    }
  } catch (error) {
    console.error("Marketplace guest invitation was delivered but sent status update failed", { invitationId, error });
  }

  // admin_audit_logs is intentionally FK-scoped to real authenticated users.
  // Automated Marketplace actors stay traceable on marketplace_quote_invitations.created_by_admin_user_id;
  // never fabricate a user row or weaken the audit FK merely to log a system dispatch.
  if (!input.adminUserId.trim().startsWith("system:")) {
    try {
      await sql`
        insert into admin_audit_logs (
          admin_user_id, action, reason, new_value
        ) values (
          ${input.adminUserId},
          'marketplace.guest_quote_invited',
          'Quote Admin sent a guest marketplace invitation to an unclaimed company profile',
          ${JSON.stringify({
            invitation_id: invitationId,
            quote_request_id: input.quoteRequestId,
            profile_id: input.profileId,
            recipient_email: recipientEmail,
            wave,
            sent_status_recorded: sentStatusRecorded,
          })}::jsonb
        )
      `;
    } catch (error) {
      console.error("Marketplace guest invitation was delivered but audit logging failed", { invitationId, error });
    }
  }

  return { ok: true as const, invitationId };
}

async function loadGuestQuoteView(
  token: string,
  options?: {
    markViewed?: boolean;
    allowExpired?: boolean;
    allowClosed?: boolean;
    useOptOutToken?: boolean;
  },
) {
  if (!validToken(token)) return null;
  const sql = getSql();
  if (!sql) return null;
  const tokenHash = hashMarketplaceGuestToken(token);
  const useOptOutToken = Boolean(options?.useOptOutToken);

  const rows = await sql`
    select
      i.id::text as invitation_id,
      i.status,
      i.expires_at::text,
      i.profile_id::text as profile_id,
      exists (
        select 1
        from company_directory_official_facts authority_facts
        join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_facts.profile_id
        where authority_facts.profile_id = p.id
          and authority_facts.source_payload_hash <> ''
          and authority_facts.last_synced_at >= p.last_synced_at
          and authority_facts.deregistration_date is null
          and authority_facts.advertising_blocked is false
          and (
            case
              when jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                then jsonb_array_length(authority_facts.ongoing_procedures)
              else 1
            end
          ) = 0
          and authority_scb.source_payload_hash <> ''
          and authority_scb.last_synced_at >= now() - interval '7 days'
          and authority_scb.last_synced_at >= p.last_synced_at
          and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = p.updated_at::text
          and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
          and jsonb_typeof(authority_scb.conflicts) = 'array'
          and jsonb_array_length(authority_scb.conflicts) = 0
          and jsonb_typeof(authority_scb.workplaces) = 'array'
          and jsonb_array_length(authority_scb.workplaces) = 1
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
          and (
            translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
            or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
          )
      ) as has_current_authority,
      exists (
        select 1
        from company_directory_profiles authority_profile
        left join company_directory_official_facts authority_facts
          on authority_facts.profile_id = authority_profile.id
        left join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_profile.id
        where authority_profile.id = p.id
          and (
            authority_profile.publication_status is distinct from 'published'
            or authority_profile.is_active is not true
            or authority_profile.privacy_blocked is true
            or authority_profile.organization_kind is distinct from 'juridical_person'
            or authority_profile.claimed_workspace_id is not null
            or (
              authority_facts.source_payload_hash <> ''
              and authority_facts.last_synced_at >= authority_profile.last_synced_at
              and (
                authority_facts.deregistration_date is not null
                or authority_facts.advertising_blocked is true
                or (
                  jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                  and jsonb_array_length(authority_facts.ongoing_procedures) > 0
                )
              )
            )
            or (
              authority_facts.source_payload_hash <> ''
              and authority_facts.last_synced_at >= authority_profile.last_synced_at
              and authority_scb.source_payload_hash <> ''
              and authority_scb.last_synced_at >= now() - interval '7 days'
              and authority_scb.last_synced_at >= authority_profile.last_synced_at
              and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = authority_profile.updated_at::text
              and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
              and (
                (
                  jsonb_typeof(authority_scb.conflicts) = 'array'
                  and jsonb_array_length(authority_scb.conflicts) > 0
                )
                or (
                  jsonb_typeof(authority_scb.conflicts) = 'array'
                  and jsonb_array_length(authority_scb.conflicts) = 0
                  and jsonb_typeof(authority_scb.workplaces) = 'array'
                  and jsonb_array_length(authority_scb.workplaces) = 1
                  and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
                  and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
                  and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
                  and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
                  and not (
                    translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
                    or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
                  )
                )
              )
            )
          )
      ) as has_hard_block,
      exists (
        select 1
        from marketplace_outreach_suppressions suppression
        where suppression.email_normalized = lower(btrim(i.recipient_email))
      ) as recipient_suppressed,
      p.display_name,
      p.public_slug,
      q.reference_id,
      q.category,
      q.service_type,
      q.city,
      q.postal_code,
      q.customer_address_line1,
      q.description,
      q.contact_name,
      q.contact_email,
      q.contact_phone,
      q.preferred_date,
      q.status as quote_status,
      o.price_kind,
      o.currency,
      o.amount_minor,
      o.available_date::text,
      o.company_note,
      o.submitted_at::text
    from marketplace_quote_invitations i
    join quote_requests q on q.id = i.quote_request_id
    join company_directory_profiles p on p.id = i.profile_id
    left join marketplace_quote_offers o on o.invitation_id = i.id
    where (
      (${useOptOutToken} and i.opt_out_token_hash = ${tokenHash})
      or (not ${useOptOutToken} and i.token_hash = ${tokenHash})
    )
    limit 1
  `;
  const row = rows[0];
  if (!row) return null;
  if (Boolean(row.recipient_suppressed)) row.status = "suppressed";

  if (!useOptOutToken
      && AUTHORITY_GUARDED_INVITATION_STATUSES.has(String(row.status))
      && !Boolean(row.has_current_authority)) {
    if (!Boolean(row.has_hard_block)) return null;
    const [, , , cancelledRows] = await sql.transaction((txn) => [
      txn`
        select profile.id
        from marketplace_quote_invitations invitation
        join company_directory_profiles profile on profile.id = invitation.profile_id
        where invitation.id = ${String(row.invitation_id)}::uuid
        for update of profile
      `,
      txn`
        select facts.profile_id
        from marketplace_quote_invitations invitation
        join company_directory_official_facts facts on facts.profile_id = invitation.profile_id
        where invitation.id = ${String(row.invitation_id)}::uuid
        for update of facts
      `,
      txn`
        select scb.profile_id
        from marketplace_quote_invitations invitation
        join company_directory_scb_enrichment scb on scb.profile_id = invitation.profile_id
        where invitation.id = ${String(row.invitation_id)}::uuid
        for update of scb
      `,
      txn`
      update marketplace_quote_invitations invitation
      set status = 'cancelled',
            token_hash = encode(digest(invitation.id::text || ':' || gen_random_uuid()::text, 'sha256'), 'hex'),
            dispatch_token = null,
            provider_claimed_at = null,
            updated_at = now()
        where invitation.id = ${String(row.invitation_id)}::uuid
          and invitation.status in ('pending', 'sending', 'sent', 'viewed', 'delivery_failed', 'delivery_uncertain')
        and exists (
          select 1
          from company_directory_profiles authority_profile
          left join company_directory_official_facts authority_facts
            on authority_facts.profile_id = authority_profile.id
          left join company_directory_scb_enrichment authority_scb
            on authority_scb.profile_id = authority_profile.id
          where authority_profile.id = invitation.profile_id
            and (
              authority_profile.publication_status is distinct from 'published'
              or authority_profile.is_active is not true
              or authority_profile.privacy_blocked is true
              or authority_profile.organization_kind is distinct from 'juridical_person'
              or authority_profile.claimed_workspace_id is not null
              or (
                authority_facts.source_payload_hash <> ''
                and authority_facts.last_synced_at >= authority_profile.last_synced_at
                and (
                  authority_facts.deregistration_date is not null
                  or authority_facts.advertising_blocked is true
                  or (
                    jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                    and jsonb_array_length(authority_facts.ongoing_procedures) > 0
                  )
                )
              )
              or (
                authority_facts.source_payload_hash <> ''
                and authority_facts.last_synced_at >= authority_profile.last_synced_at
                and authority_scb.source_payload_hash <> ''
                and authority_scb.last_synced_at >= now() - interval '7 days'
                and authority_scb.last_synced_at >= authority_profile.last_synced_at
                and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = authority_profile.updated_at::text
                and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
                and (
                  (
                    jsonb_typeof(authority_scb.conflicts) = 'array'
                    and jsonb_array_length(authority_scb.conflicts) > 0
                  )
                  or (
                    jsonb_typeof(authority_scb.conflicts) = 'array'
                    and jsonb_array_length(authority_scb.conflicts) = 0
                    and jsonb_typeof(authority_scb.workplaces) = 'array'
                    and jsonb_array_length(authority_scb.workplaces) = 1
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
                    and not (
                      translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
                      or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
                    )
                  )
                )
              )
            )
        )
      returning invitation.id::text
      `,
    ]);
    if (cancelledRows[0]?.id) return null;

    const currentState = await readCurrentInvitationAuthorityState(sql, String(row.invitation_id), tokenHash);
    if (
      !currentState
      || Boolean(currentState.recipient_suppressed)
      || !Boolean(currentState.has_current_authority)
      || ["suppressed", "declined", "cancelled", "expired"].includes(String(currentState.status))
    ) {
      return null;
    }
    row.status = String(currentState.status);
    row.has_current_authority = true;
  }

  const quoteOpen = isQuoteRequestOpenForMatchingOrDelivery(String(row.quote_status));
  if (!quoteOpen && !options?.allowClosed) return null;

  const expiresAt = new Date(String(row.expires_at));
  const validExpiresAt = Number.isFinite(expiresAt.getTime());
  const expired = !validExpiresAt || expiresAt.getTime() <= Date.now();
  if (expired && String(row.status) !== "responded" && String(row.status) !== "suppressed") {
    await sql`
      update marketplace_quote_invitations
      set status = 'expired', updated_at = now()
      where id = ${String(row.invitation_id)}::uuid
        and status in ('pending', 'sending', 'sent', 'viewed', 'delivery_failed')
    `;
    if (!options?.allowExpired) return null;
  }

  if (quoteOpen && options?.markViewed && String(row.status) === "sent" && !expired) {
    const viewedRows = await sql`
      update marketplace_quote_invitations
      set status = 'viewed', viewed_at = coalesce(viewed_at, now()), updated_at = now()
      where id = ${String(row.invitation_id)}::uuid and status = 'sent'
      returning status
    `;
    if (viewedRows[0]?.status) {
      row.status = String(viewedRows[0].status);
    } else {
      const currentState = await readCurrentInvitationAuthorityState(sql, String(row.invitation_id), tokenHash);
      if (
        !currentState
        || Boolean(currentState.recipient_suppressed)
        || !Boolean(currentState.has_current_authority)
        || ["suppressed", "declined", "cancelled", "expired"].includes(String(currentState.status))
      ) {
        return null;
      }
      row.status = String(currentState.status);
    }
  }

  return buildMarketplaceGuestQuoteView(
    row as Record<string, unknown>,
    validExpiresAt ? expiresAt.toISOString() : "",
    expired,
  );
}

export async function getMarketplaceGuestQuoteView(token: string) {
  return loadGuestQuoteView(token, { markViewed: true });
}

export async function getMarketplaceGuestOptOutView(token: string) {
  return loadGuestQuoteView(token, {
    allowExpired: true,
    allowClosed: true,
    useOptOutToken: true,
  });
}

export async function submitMarketplaceGuestQuote(input: {
  token: string;
  priceKind: "fixed" | "estimate" | "inspection_required";
  amountMinor: number;
  availableDate: string | null;
  companyNote: string;
}) {
  const sql = getSql();
  if (!sql || !validToken(input.token)) return { ok: false as const, code: "invalid" };
  const tokenHash = hashMarketplaceGuestToken(input.token);
  const rows = await sql`
    select
      i.id::text as invitation_id,
      i.quote_request_id::text,
      i.profile_id::text,
      i.workspace_id::text,
      i.status,
      i.expires_at::text,
      q.status as quote_status,
      exists (
        select 1
        from company_directory_official_facts authority_facts
        join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_facts.profile_id
        where authority_facts.profile_id = p.id
          and authority_facts.source_payload_hash <> ''
          and authority_facts.last_synced_at >= p.last_synced_at
          and authority_facts.deregistration_date is null
          and authority_facts.advertising_blocked is false
          and (
            case
              when jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                then jsonb_array_length(authority_facts.ongoing_procedures)
              else 1
            end
          ) = 0
          and authority_scb.source_payload_hash <> ''
          and authority_scb.last_synced_at >= now() - interval '7 days'
          and authority_scb.last_synced_at >= p.last_synced_at
          and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = p.updated_at::text
          and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
          and jsonb_typeof(authority_scb.conflicts) = 'array'
          and jsonb_array_length(authority_scb.conflicts) = 0
          and jsonb_typeof(authority_scb.workplaces) = 'array'
          and jsonb_array_length(authority_scb.workplaces) = 1
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
          and (
            translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
            or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
          )
      ) as has_current_authority,
      exists (
        select 1
        from company_directory_profiles authority_profile
        left join company_directory_official_facts authority_facts
          on authority_facts.profile_id = authority_profile.id
        left join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_profile.id
        where authority_profile.id = p.id
          and (
            authority_profile.publication_status is distinct from 'published'
            or authority_profile.is_active is not true
            or authority_profile.privacy_blocked is true
            or authority_profile.organization_kind is distinct from 'juridical_person'
            or authority_profile.claimed_workspace_id is not null
            or (
              authority_facts.source_payload_hash <> ''
              and authority_facts.last_synced_at >= authority_profile.last_synced_at
              and (
                authority_facts.deregistration_date is not null
                or authority_facts.advertising_blocked is true
                or (
                  jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                  and jsonb_array_length(authority_facts.ongoing_procedures) > 0
                )
              )
            )
            or (
              authority_facts.source_payload_hash <> ''
              and authority_facts.last_synced_at >= authority_profile.last_synced_at
              and authority_scb.source_payload_hash <> ''
              and authority_scb.last_synced_at >= now() - interval '7 days'
              and authority_scb.last_synced_at >= authority_profile.last_synced_at
              and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = authority_profile.updated_at::text
              and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
              and (
                (
                  jsonb_typeof(authority_scb.conflicts) = 'array'
                  and jsonb_array_length(authority_scb.conflicts) > 0
                )
                or (
                  jsonb_typeof(authority_scb.conflicts) = 'array'
                  and jsonb_array_length(authority_scb.conflicts) = 0
                  and jsonb_typeof(authority_scb.workplaces) = 'array'
                  and jsonb_array_length(authority_scb.workplaces) = 1
                  and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
                  and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
                  and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
                  and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
                  and not (
                    translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
                    or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
                  )
                )
              )
            )
          )
      ) as has_hard_block
    from marketplace_quote_invitations i
    join quote_requests q on q.id = i.quote_request_id
    join company_directory_profiles p on p.id = i.profile_id
    where i.token_hash = ${tokenHash}
    limit 1
  `;
  const row = rows[0];
  if (!row) return { ok: false as const, code: "invalid" };
  if (!isQuoteRequestOpenForMatchingOrDelivery(String(row.quote_status))) {
    return { ok: false as const, code: "closed" };
  }
  if (["suppressed", "declined", "cancelled", "expired"].includes(String(row.status))) {
    return { ok: false as const, code: "closed" };
  }
  if (AUTHORITY_GUARDED_INVITATION_STATUSES.has(String(row.status)) && !Boolean(row.has_current_authority)) {
    if (!Boolean(row.has_hard_block)) {
      return { ok: false as const, code: "closed" };
    }
    const [, , , cancelledRows] = await sql.transaction((txn) => [
      txn`
        select profile.id
        from marketplace_quote_invitations invitation
        join company_directory_profiles profile on profile.id = invitation.profile_id
        where invitation.id = ${String(row.invitation_id)}::uuid
        for update of profile
      `,
      txn`
        select facts.profile_id
        from marketplace_quote_invitations invitation
        join company_directory_official_facts facts on facts.profile_id = invitation.profile_id
        where invitation.id = ${String(row.invitation_id)}::uuid
        for update of facts
      `,
      txn`
        select scb.profile_id
        from marketplace_quote_invitations invitation
        join company_directory_scb_enrichment scb on scb.profile_id = invitation.profile_id
        where invitation.id = ${String(row.invitation_id)}::uuid
        for update of scb
      `,
      txn`
      update marketplace_quote_invitations invitation
      set status = 'cancelled',
            token_hash = encode(digest(invitation.id::text || ':' || gen_random_uuid()::text, 'sha256'), 'hex'),
            dispatch_token = null,
            provider_claimed_at = null,
            updated_at = now()
        where invitation.id = ${String(row.invitation_id)}::uuid
          and invitation.status in ('pending', 'sending', 'sent', 'viewed', 'delivery_failed', 'delivery_uncertain')
        and exists (
          select 1
          from company_directory_profiles authority_profile
          left join company_directory_official_facts authority_facts
            on authority_facts.profile_id = authority_profile.id
          left join company_directory_scb_enrichment authority_scb
            on authority_scb.profile_id = authority_profile.id
          where authority_profile.id = invitation.profile_id
            and (
              authority_profile.publication_status is distinct from 'published'
              or authority_profile.is_active is not true
              or authority_profile.privacy_blocked is true
              or authority_profile.organization_kind is distinct from 'juridical_person'
              or authority_profile.claimed_workspace_id is not null
              or (
                authority_facts.source_payload_hash <> ''
                and authority_facts.last_synced_at >= authority_profile.last_synced_at
                and (
                  authority_facts.deregistration_date is not null
                  or authority_facts.advertising_blocked is true
                  or (
                    jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                    and jsonb_array_length(authority_facts.ongoing_procedures) > 0
                  )
                )
              )
              or (
                authority_facts.source_payload_hash <> ''
                and authority_facts.last_synced_at >= authority_profile.last_synced_at
                and authority_scb.source_payload_hash <> ''
                and authority_scb.last_synced_at >= now() - interval '7 days'
                and authority_scb.last_synced_at >= authority_profile.last_synced_at
                and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = authority_profile.updated_at::text
                and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
                and (
                  (
                    jsonb_typeof(authority_scb.conflicts) = 'array'
                    and jsonb_array_length(authority_scb.conflicts) > 0
                  )
                  or (
                    jsonb_typeof(authority_scb.conflicts) = 'array'
                    and jsonb_array_length(authority_scb.conflicts) = 0
                    and jsonb_typeof(authority_scb.workplaces) = 'array'
                    and jsonb_array_length(authority_scb.workplaces) = 1
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
                    and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
                    and not (
                      translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
                      or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
                    )
                  )
                )
              )
            )
        )
      returning invitation.id::text
      `,
    ]);
    if (cancelledRows[0]?.id) return { ok: false as const, code: "closed" };

    const currentState = await readCurrentInvitationAuthorityState(sql, String(row.invitation_id), tokenHash);
    if (
      !currentState
      || Boolean(currentState.recipient_suppressed)
      || !Boolean(currentState.has_current_authority)
      || ["suppressed", "declined", "cancelled", "expired"].includes(String(currentState.status))
    ) {
      return { ok: false as const, code: "closed" };
    }
    if (String(currentState.status) === "responded") {
      return { ok: false as const, code: "already_responded" };
    }
    row.status = String(currentState.status);
    row.has_current_authority = true;
  }
  const expiresAt = new Date(String(row.expires_at));
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
    await sql`
      update marketplace_quote_invitations
      set status = 'expired', updated_at = now()
      where id = ${String(row.invitation_id)}::uuid and status in ('pending', 'sending', 'sent', 'viewed')
    `;
    return { ok: false as const, code: "expired" };
  }
  if (String(row.status) === "responded") return { ok: false as const, code: "already_responded" };

  const amountMinor = Math.max(0, Math.min(1_000_000_000, Math.round(input.amountMinor)));
  if (input.priceKind !== "inspection_required" && amountMinor <= 0) {
    return { ok: false as const, code: "invalid_amount" };
  }
  const companyNote = input.companyNote.trim().slice(0, 4000);
  const availableDate = input.availableDate && /^\d{4}-\d{2}-\d{2}$/.test(input.availableDate)
    ? input.availableDate
    : null;

  let inserted;
  try {
    const [, , , submitted] = await sql.transaction((txn) => [
      txn`select id from company_directory_profiles where id = ${String(row.profile_id)}::uuid for update`,
      txn`select profile_id from company_directory_official_facts where profile_id = ${String(row.profile_id)}::uuid for update`,
      txn`select profile_id from company_directory_scb_enrichment where profile_id = ${String(row.profile_id)}::uuid for update`,
      txn`
      with authority_guard as materialized (
        select 1
        from company_directory_profiles authority_profile
        join company_directory_official_facts authority_facts
          on authority_facts.profile_id = authority_profile.id
        join company_directory_scb_enrichment authority_scb
          on authority_scb.profile_id = authority_profile.id
        join marketplace_quote_invitations guarded_invitation
          on guarded_invitation.id = ${String(row.invitation_id)}::uuid
         and guarded_invitation.profile_id = authority_profile.id
        where authority_profile.id = ${String(row.profile_id)}::uuid
          and guarded_invitation.token_hash = ${tokenHash}
          and guarded_invitation.status in ('pending', 'sending', 'sent', 'viewed', 'delivery_failed', 'delivery_uncertain', 'responded')
          and not exists (
            select 1
            from marketplace_outreach_suppressions suppression
            where suppression.email_normalized = lower(btrim(guarded_invitation.recipient_email))
          )
          and authority_facts.source_payload_hash <> ''
          and authority_facts.last_synced_at >= authority_profile.last_synced_at
          and authority_facts.deregistration_date is null
          and authority_facts.advertising_blocked is false
          and (
            case
              when jsonb_typeof(authority_facts.ongoing_procedures) = 'array'
                then jsonb_array_length(authority_facts.ongoing_procedures)
              else 1
            end
          ) = 0
          and authority_scb.source_payload_hash <> ''
          and authority_scb.last_synced_at >= now() - interval '7 days'
          and authority_scb.last_synced_at >= authority_profile.last_synced_at
          and authority_scb.provenance #>> '{comparisonSnapshot,profileUpdatedToken}' = authority_profile.updated_at::text
          and authority_scb.provenance #>> '{comparisonSnapshot,officialFactsLastSyncedToken}' = authority_facts.last_synced_at::text
          and jsonb_typeof(authority_scb.conflicts) = 'array'
          and jsonb_array_length(authority_scb.conflicts) = 0
          and jsonb_typeof(authority_scb.workplaces) = 'array'
          and jsonb_array_length(authority_scb.workplaces) = 1
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'addressLine'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'postalCode'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city'), '') is not null
          and nullif(btrim(authority_scb.workplaces->0->>'municipality'), '') is not null
          and (
            translate(lower(btrim(authority_scb.workplaces->0->'visitingAddress'->>'city')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_LOCATION_CSV}, ','))
            or translate(lower(btrim(authority_scb.workplaces->0->>'municipality')), 'ÅÄÖ', 'åäö') = any(string_to_array(${PILOT_MUNICIPALITY_CSV}, ','))
          )
        limit 1
      ), submitted_offer as (
        insert into marketplace_quote_offers (
          invitation_id, quote_request_id, profile_id, workspace_id,
          status, price_kind, currency, amount_minor, available_date, company_note
        )
        select
          ${String(row.invitation_id)}::uuid,
          ${String(row.quote_request_id)}::uuid,
          ${String(row.profile_id)}::uuid,
          ${String(row.workspace_id || "") || null}::uuid,
          'submitted', ${input.priceKind}, 'SEK', ${amountMinor}, ${availableDate}::date, ${companyNote}
        from authority_guard
        on conflict (invitation_id) do nothing
        returning id, invitation_id, quote_request_id
      ), marked_invitation as (
        update marketplace_quote_invitations invitation
        set status = 'responded', responded_at = now(), updated_at = now()
        from submitted_offer offer
        where invitation.id = offer.invitation_id
        returning invitation.id
      ), marked_request as (
        update quote_requests request
        set status = 'answered', updated_at = now()
        from submitted_offer offer
        where request.id = offer.quote_request_id
          and request.status in ('submitted', 'pending_review', 'approved', 'matched', 'answered')
        returning request.id
      )
      select id::text, true as authority_current from submitted_offer
      union all
      select null::text as id, exists(select 1 from authority_guard) as authority_current
      where not exists(select 1 from submitted_offer)
      limit 1
      `,
    ]);
    inserted = submitted;
  } catch (error) {
    const details = databaseErrorDetails(error);
    if (
      details.code === "23514"
      && (details.message.includes("marketplace_quote_closed")
        || details.message.includes("marketplace_recipient_suppressed")
        || details.message.includes("marketplace_profile_ineligible"))
    ) {
      return { ok: false as const, code: "closed" };
    }
    throw error;
  }
  if (inserted[0]?.authority_current === false) return { ok: false as const, code: "closed" };
  if (!inserted[0]?.id) return { ok: false as const, code: "already_responded" };

  return { ok: true as const, offerId: String(inserted[0].id) };
}

export async function suppressMarketplaceGuestRecipient(token: string) {
  if (!isValidMarketplaceGuestToken(token)) {
    return { ok: false as const, code: "invalid" };
  }

  const sql = getSql();
  if (!sql) return { ok: false as const, code: "invalid" };
  const tokenHash = hashMarketplaceGuestToken(token);
  const rows = await sql`
    select id::text, profile_id::text, lower(btrim(recipient_email)) as recipient_email
    from marketplace_quote_invitations
    where opt_out_token_hash = ${tokenHash}
    limit 1
  `;
  const row = rows[0];
  if (!row) return { ok: false as const, code: "invalid" };

  return suppressMarketplaceGuestRecipientIdentity(sql, {
    invitationId: String(row.id),
    profileId: String(row.profile_id),
    recipientEmail: String(row.recipient_email),
  });
}
