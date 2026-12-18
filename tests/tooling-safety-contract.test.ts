import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

function source(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8").replaceAll("\r\n", "\n");
}

function runSonarValidation(overrides: Record<string, string>) {
  return spawnSync(
    process.execPath,
    [resolve(process.cwd(), "scripts/validate-sonarqube-config.mjs")],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        SONAR_TOKEN: "test-token",
        SONAR_PROJECT_KEY: "test-project",
        SONAR_HOST_URL: "",
        SONAR_ORGANIZATION: "",
        ...overrides,
      },
    },
  );
}


const reviewHead = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const codeRabbitInvocationMarker = `<!-- CodeRabbit review command invocation: v2:${"a".repeat(64)} -->`;

function ciReviewGateShellBlock() {
  const ci = source(".github/workflows/ci.yml");
  const gateStart = ci.indexOf("  e2e_public_smoke:\n");
  const marker = '          if ! [[ "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]]; then';
  const start = ci.indexOf(marker, gateStart);
  const refusalMarker = '          echo "Refused: no acceptable exact-head review decision within the gate window."';
  const refusal = ci.indexOf(refusalMarker, start);
  const exitIndex = ci.indexOf("          exit 1", refusal);
  expect(gateStart).toBeGreaterThanOrEqual(0);
  expect(start).toBeGreaterThan(gateStart);
  expect(refusal).toBeGreaterThan(start);
  expect(exitIndex).toBeGreaterThan(refusal);

  const helpers = ["primary_coderabbit_not_dismissed", "reviewforge_quota_receipt_snapshot"].map((name) => {
    const begin = ci.indexOf(`          ${name}() {`, gateStart);
    const close = ci.indexOf("\n          }\n", begin);
    expect(begin).toBeGreaterThan(gateStart);
    expect(close).toBeGreaterThan(begin);
    return ci.slice(begin, close + "\n          }".length);
  });
  return [...helpers, ci.slice(start, exitIndex + "          exit 1".length)]
    .join("\n")
    .split("\n")
    .map((line) => line.startsWith("          ") ? line.slice(10) : line)
    .join("\n");
}

type CiReviewFixture = {
  changedFiles: string;
  reportedFileCount?: number;
  firstReviews?: Array<Record<string, unknown>>;
  laterReviews?: Array<Record<string, unknown>>;
  reviewsAfterHold?: Array<Record<string, unknown>>;
  comments?: Array<Record<string, unknown>>;
  commentsOnFirstReread?: Array<Record<string, unknown>>;
  reactions?: Array<Record<string, unknown>>;
  inlineComments?: Array<Record<string, unknown>>;
  headSha?: string;
  headAfterLoopCheck?: string;
  failOnPost?: boolean;
};

function toNdjson(items: Array<Record<string, unknown>> = []) {
  return items.map((item) => JSON.stringify(item)).join("\n");
}

function runCiReviewFixture(fixture: CiReviewFixture) {
  const dir = mkdtempSync(join(tmpdir(), "proffera-ci-review-"));
  const fakeGh = join(dir, "gh");
  const fakeSleep = join(dir, "sleep");
  const fakeSeq = join(dir, "seq");
  const script = join(dir, "review-gate.sh");
  const stateFile = join(dir, "reviews-count");
  const headStateFile = join(dir, "head-count");
  const commentStateFile = join(dir, "comment-count");

  writeFileSync(fakeGh, `#!/usr/bin/env bash
set -euo pipefail
args="$*"
if [[ "$args" == *"/pulls/801/files?per_page=100"* ]]; then
  printf '%s\\n' "$FAKE_CHANGED_FILES"
  exit 0
fi
if [[ "$args" == *"/pulls/801/reviews?per_page=100"* ]]; then
  count=0
  [ -f "$FAKE_REVIEW_STATE" ] && count="$(cat "$FAKE_REVIEW_STATE")"
  if [ "$count" -eq 0 ]; then
    printf '%s\\n' "$FAKE_FIRST_REVIEWS"
  elif [ "$count" -ge 2 ] && [ -n "$FAKE_REVIEWS_AFTER_HOLD" ]; then
    printf '%s\\n' "$FAKE_REVIEWS_AFTER_HOLD"
  else
    printf '%s\\n' "$FAKE_LATER_REVIEWS"
  fi
  printf '%s' "$((count + 1))" > "$FAKE_REVIEW_STATE"
  exit 0
fi
if [[ "$args" == *"/issues/801/comments?per_page=100"* ]]; then
  count=0
  [ -f "$FAKE_COMMENT_STATE" ] && count="$(cat "$FAKE_COMMENT_STATE")"
  printf '%s' "$((count + 1))" > "$FAKE_COMMENT_STATE"
  if [ "$count" -eq 1 ] && [ -n "$FAKE_COMMENTS_FIRST_REREAD" ]; then
    printf '%s\\n' "$FAKE_COMMENTS_FIRST_REREAD"
  else
    printf '%s\\n' "$FAKE_COMMENTS"
  fi
  exit 0
fi
if [[ "$args" == *"/issues/comments/42/reactions?per_page=100"* ]]; then
  printf '%s\\n' "$FAKE_REACTIONS"
  exit 0
fi
if [[ "$args" == *"/pulls/801/comments?per_page=100"* ]]; then
  printf '%s\\n' "$FAKE_INLINE_COMMENTS"
  exit 0
fi
if [ "$1" = "api" ] && [ "\${2:-}" = "repos/ibboabdoli-ai/Proffera/pulls/801" ]; then
  if [[ "$args" == *"--jq .head.sha"* ]]; then
    count=0
    [ -f "$FAKE_HEAD_STATE" ] && count="$(cat "$FAKE_HEAD_STATE")"
    if [ "$count" -eq 0 ] || [ -z "$FAKE_HEAD_AFTER_LOOP" ]; then
      printf '%s\\n' "$FAKE_HEAD_SHA"
    else
      printf '%s\\n' "$FAKE_HEAD_AFTER_LOOP"
    fi
    printf '%s' "$((count + 1))" > "$FAKE_HEAD_STATE"
  else
    printf '{"head":{"sha":"%s"},"changed_files":%s,"labels":[{"name":"needs-ai-review"}]}\\n' "$FAKE_HEAD_SHA" "$FAKE_REPORTED_FILE_COUNT"
  fi
  exit 0
fi
if [[ "$args" == *"--method POST"* || "$args" == *"-X POST"* ]]; then
  if [ "$FAIL_ON_POST" = "true" ]; then
    printf 'unexpected POST: %s\\n' "$args" >&2
    exit 90
  fi
  printf '{"id":42,"created_at":"2026-08-31T10:02:00Z"}\\n'
  exit 0
fi
printf 'unexpected gh invocation: %s\\n' "$args" >&2
exit 91
`, { mode: 0o755 });
  writeFileSync(fakeSeq, "#!/usr/bin/env bash\nprintf '%s\\n' 1 2 3\n", { mode: 0o755 });
  writeFileSync(fakeSleep, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(script, `#!/usr/bin/env bash
set -euo pipefail
REPOSITORY=ibboabdoli-ai/Proffera
PR_NUMBER=801
HEAD_SHA="$FAKE_INITIAL_HEAD_SHA"
${ciReviewGateShellBlock()}
`, { mode: 0o755 });

  const reportedFileCount = fixture.reportedFileCount ?? fixture.changedFiles.split("\n").filter(Boolean).length;
  const result = spawnSync("bash", [script], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
      FAKE_CHANGED_FILES: fixture.changedFiles,
      FAKE_REPORTED_FILE_COUNT: String(reportedFileCount),
      FAKE_FIRST_REVIEWS: toNdjson(fixture.firstReviews),
      FAKE_LATER_REVIEWS: toNdjson(fixture.laterReviews ?? fixture.firstReviews),
      FAKE_REVIEWS_AFTER_HOLD: toNdjson(fixture.reviewsAfterHold),
      FAKE_COMMENTS: toNdjson(fixture.comments),
      FAKE_COMMENTS_FIRST_REREAD: toNdjson(fixture.commentsOnFirstReread),
      FAKE_COMMENT_STATE: commentStateFile,
      FAKE_REACTIONS: toNdjson(fixture.reactions),
      FAKE_INLINE_COMMENTS: toNdjson(fixture.inlineComments),
      FAKE_INITIAL_HEAD_SHA: fixture.headSha ?? reviewHead,
      FAKE_HEAD_SHA: reviewHead,
      FAKE_HEAD_AFTER_LOOP: fixture.headAfterLoopCheck ?? "",
      FAKE_HEAD_STATE: headStateFile,
      FAKE_REVIEW_STATE: stateFile,
      FAIL_ON_POST: fixture.failOnPost ? "true" : "false",
    },
  });

  rmSync(dir, { recursive: true, force: true });
  return result;
}

function codeRabbitRequestComments() {
  return [
    {
      id: 10,
      user: { login: "github-actions[bot]" },
      body: `<!-- proffera-coderabbit-final-review-request:${reviewHead} -->\n@coderabbitai review`,
      created_at: "2026-08-31T10:00:00Z",
      updated_at: "2026-08-31T10:00:00Z",
    },
  ];
}

function codeRabbitInvocationComment(createdAt = "2026-08-31T10:01:00Z") {
  return {
    id: 11,
    user: { login: "coderabbitai[bot]" },
    body: `${codeRabbitInvocationMarker}\n<details>\n<summary>🧩 Analysis chain</summary>\n</details>`,
    created_at: createdAt,
    updated_at: createdAt,
  };
}

function cleanCodeRabbitBody(head = reviewHead, marker = codeRabbitInvocationMarker) {
  return `${marker}\n@ibboabdoli-ai Final exact-head review is complete for \`${head}\`.\n\nI found no issues.`;
}

function cleanCodeRabbitFinalComment(overrides: Record<string, unknown> = {}) {
  return {
    id: 12,
    user: { login: "coderabbitai[bot]" },
    body: cleanCodeRabbitBody(),
    created_at: "2026-08-31T10:03:00Z",
    updated_at: "2026-08-31T10:03:00Z",
    ...overrides,
  };
}

function legacyCleanCodeRabbitSummary(overrides: Record<string, unknown> = {}) {
  return {
    id: 13,
    user: { login: "coderabbitai[bot]" },
    body: `<!-- recent_review_start -->\nNo actionable comments were generated in the recent review.\n${reviewHead}\n<!-- recent_review_end -->`,
    created_at: "2026-08-31T09:59:00Z",
    updated_at: "2026-08-31T10:03:00Z",
    ...overrides,
  };
}

function trustedCodexRequestComment() {
  return {
    id: 42,
    user: { login: "ibboabdoli-ai" },
    body: `<!-- proffera-codex-fallback-review-request:${reviewHead} -->\n@codex review`,
    created_at: "2026-08-31T10:02:00Z",
  };
}

function fallbackComments() {
  return [
    ...codeRabbitRequestComments(),
    {
      id: 11,
      user: { login: "coderabbitai[bot]" },
      body: "Review rate limited",
      created_at: "2026-08-31T10:01:00Z",
      updated_at: "2026-08-31T10:01:00Z",
    },
    trustedCodexRequestComment(),
  ];
}

function timeoutFallbackComments() {
  return [
    ...codeRabbitRequestComments(),
    trustedCodexRequestComment(),
  ];
}

function cleanCodexReaction() {
  return [{
    user: { login: "chatgpt-codex-connector[bot]" },
    content: "+1",
    created_at: "2026-08-31T10:03:00Z",
  }];
}

function cleanCodexComment(overrides: Record<string, unknown> = {}) {
  return {
    id: 43,
    user: { login: "chatgpt-codex-connector[bot]" },
    body: `Codex Review: Didn't find any major issues. Breezy!\n\n**Reviewed commit:** \`${reviewHead.slice(0, 10)}\``,
    created_at: "2026-08-31T10:03:00Z",
    updated_at: "2026-08-31T10:03:00Z",
    ...overrides,
  };
}

function largeSafeChange() {
  return Array.from({ length: 12 }, (_, index) => `src/features/example-${index}.ts`).join("\n");
}

describe("tooling safety contract", () => {
  it("enforces the pinned Graphify release even when graphify is already installed", () => {
    const skill = source(".codex/skills/graphify/SKILL.md");

    expect(skill).toContain('GRAPHIFY_VERSION="0.9.42"');
    expect(skill).toContain("graphify --version 2>&1 | grep -Eq");
    expect(skill).toContain('uv tool install --force "graphifyy==$GRAPHIFY_VERSION"');
    expect(skill).toContain('python3 -m pip install --upgrade "graphifyy==$GRAPHIFY_VERSION"');
    expect(skill).toContain("the active graphify executable does not match");
    expect(skill).toContain("exit 1");
  });

  it("pins GitHub Actions to immutable commit SHAs", () => {
    const ci = source(".github/workflows/ci.yml");
    const codeql = source(".github/workflows/codeql.yml");
    const sonar = source(".github/workflows/sonarqube.yml");

    expect(ci).toMatch(/actions\/checkout@[0-9a-f]{40} # v7/);
    expect(ci).toMatch(/actions\/setup-node@[0-9a-f]{40} # v7/);
    expect(ci).not.toMatch(/actions\/(checkout|setup-node)@v\d+/);

    expect(codeql).toMatch(/actions\/checkout@[0-9a-f]{40} # v7/);
    expect(codeql).toMatch(/github\/codeql-action\/init@[0-9a-f]{40} # v4/);
    expect(codeql).toMatch(/github\/codeql-action\/autobuild@[0-9a-f]{40} # v4/);
    expect(codeql).toMatch(/github\/codeql-action\/analyze@[0-9a-f]{40} # v4/);
    expect(codeql).not.toMatch(/github\/codeql-action\/(init|autobuild|analyze)@v\d+/);

    expect(sonar).toMatch(/actions\/checkout@[0-9a-f]{40} # v7/);
    const sonarActionRefs = [
      ...sonar.matchAll(/uses:\s*SonarSource\/sonarqube-scan-action@([^\s#]+)/g),
    ].map((match) => match[1]);
    expect(sonarActionRefs.length).toBeGreaterThan(0);
    for (const ref of sonarActionRefs) {
      expect(ref).toMatch(/^[0-9a-f]{40}$/);
    }
    expect(sonar).not.toMatch(/SonarSource\/sonarqube-scan-action@v\d+/);
  });

  it("keeps SonarQube opt-in, credential-safe, and advisory", () => {
    const sonar = source(".github/workflows/sonarqube.yml");
    const project = source("sonar-project.properties");

    expect(sonar).toContain("vars.SONARQUBE_ENABLED == 'true'");
    expect(sonar).toContain("github.actor != 'dependabot[bot]'");
    expect(sonar).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    expect(sonar).toContain("secrets.SONAR_TOKEN");
    expect(sonar).toContain("vars.SONAR_PROJECT_KEY");
    expect(sonar).toContain("vars.SONAR_HOST_URL");
    expect(sonar).toContain("vars.SONAR_ORGANIZATION");
    expect(sonar).toContain("fetch-depth: 0");
    expect(sonar).toContain("persist-credentials: false");
    expect(sonar).toContain("-Dsonar.qualitygate.wait=false");
    expect(sonar).toContain("node scripts/validate-sonarqube-config.mjs");
    expect(sonar).not.toContain("SONAR_TOKEN=");

    expect(project).toContain("sonar.sources=src,scripts");
    expect(project).toContain("sonar.tests=tests,e2e/tests");
    expect(project).toContain("graphify-out/**");
    expect(project).not.toContain("SONAR_TOKEN");
  });

  it("accepts exactly one SonarQube deployment mode and fails closed otherwise", () => {
    const serverOnly = runSonarValidation({ SONAR_HOST_URL: "https://sonar.example.com" });
    expect(serverOnly.status).toBe(0);

    const cloudOnly = runSonarValidation({ SONAR_ORGANIZATION: "proffera" });
    expect(cloudOnly.status).toBe(0);

    const neither = runSonarValidation({});
    expect(neither.status).toBe(1);
    expect(neither.stderr).toContain("configure SONAR_HOST_URL for SonarQube Server or SONAR_ORGANIZATION for SonarQube Cloud");

    const both = runSonarValidation({
      SONAR_HOST_URL: "https://sonar.example.com",
      SONAR_ORGANIZATION: "proffera",
    });
    expect(both.status).toBe(1);
    expect(both.stderr).toContain("configure either SonarQube Server or SonarQube Cloud mode, not both");

    const missingToken = runSonarValidation({
      SONAR_TOKEN: "",
      SONAR_ORGANIZATION: "proffera",
    });
    expect(missingToken.status).toBe(1);
    expect(missingToken.stderr).toContain("SONAR_TOKEN is required when SONARQUBE_ENABLED=true");

    const missingProjectKey = runSonarValidation({
      SONAR_PROJECT_KEY: "",
      SONAR_ORGANIZATION: "proffera",
    });
    expect(missingProjectKey.status).toBe(1);
    expect(missingProjectKey.stderr).toContain("SONAR_PROJECT_KEY is required when SONARQUBE_ENABLED=true");

    for (const result of [serverOnly, cloudOnly, neither, both, missingToken, missingProjectKey]) {
      expect(`${result.stdout}${result.stderr}`).not.toContain("test-token");
    }
  });

  it("keeps Playwright off known production hosts and aligns local navigation with its dev server", () => {
    const config = source("e2e/playwright.config.mjs");

    expect(config).toContain('"chat.proffera.se"');
    expect(config).toContain("Local Playwright targets must include an explicit port.");
    expect(config).toContain("const localServerUrl = parsedBaseUrl.origin;");
    expect(config).toContain("--hostname ${localServerHost} --port ${localServerPort}");
    expect(config).toContain("url: localServerUrl");
    expect(config).not.toContain("url: localBaseUrl");
  });

  it("accepts only trusted exact-head completed clean CodeRabbit comments", () => {
    const gate = ciReviewGateShellBlock();
    expect(gate).toContain("CodeRabbit review command invocation: v2:[0-9a-f]{64}");
    expect(gate).not.toContain("clean_summary_count");
    expect(gate).not.toContain("coderabbit_review_completion_time");
    expect(gate).toContain('terminal_count="$(jq -r');
    expect(gate).toContain('select(.state == "APPROVED")');

    const malformedHeadSha = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      headSha: reviewHead.slice(0, 39),
      failOnPost: true,
    });
    expect(malformedHeadSha.status).toBe(1);
    expect(`${malformedHeadSha.stdout}${malformedHeadSha.stderr}`).toContain("Refused: CI review head is not an exact lowercase 40-character SHA.");

    const uppercaseHeadSha = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      headSha: "A".repeat(40),
      failOnPost: true,
    });
    expect(uppercaseHeadSha.status).toBe(1);
    expect(`${uppercaseHeadSha.stdout}${uppercaseHeadSha.stderr}`).toContain("Refused: CI review head is not an exact lowercase 40-character SHA.");

    const accepted = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment()],
      failOnPost: true,
    });
    expect(accepted.status).toBe(0);
    expect(`${accepted.stdout}${accepted.stderr}`).toContain("CodeRabbit completed a clean exact-head PR comment for the current head");

    const acceptedPlainSha = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: `${codeRabbitInvocationMarker}\nFinal exact-head review is complete for ${reviewHead}.\n\nI found no issues.`,
      })],
      failOnPost: true,
    });
    expect(acceptedPlainSha.status).toBe(0);

    const editedLegacySummaryWithoutAcknowledgement = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), legacyCleanCodeRabbitSummary()],
      failOnPost: true,
    });
    expect(editedLegacySummaryWithoutAcknowledgement.status).toBe(1);

    const invocationOnlyLegacySummary = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [
        ...codeRabbitRequestComments(),
        codeRabbitInvocationComment(),
        legacyCleanCodeRabbitSummary(),
      ],
      failOnPost: true,
    });
    expect(invocationOnlyLegacySummary.status).toBe(1);

    const completedReviewWithoutSummary = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: codeRabbitRequestComments(),
      firstReviews: [{
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "COMMENTED",
        submitted_at: "2026-08-31T10:02:00Z",
      }],
      failOnPost: true,
    });
    expect(completedReviewWithoutSummary.status).toBe(1);

    const commentedReviewWithInlineFinding = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: codeRabbitRequestComments(),
      firstReviews: [{
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "COMMENTED",
        submitted_at: "2026-08-31T10:02:00Z",
      }],
      inlineComments: [{
        user: { login: "coderabbitai[bot]" },
        original_commit_id: reviewHead,
        commit_id: reviewHead,
        created_at: "2026-08-31T10:02:00Z",
      }],
      failOnPost: true,
    });
    expect(commentedReviewWithInlineFinding.status).toBe(1);
    expect(`${commentedReviewWithInlineFinding.stdout}${commentedReviewWithInlineFinding.stderr}`).toContain(
      "CodeRabbit posted current-head review findings",
    );

    const noRequestMarkerInlineFinding = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [],
      firstReviews: [{
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "COMMENTED",
        submitted_at: "2026-08-31T10:02:00Z",
      }],
      inlineComments: [{
        user: { login: "coderabbitai[bot]" },
        original_commit_id: reviewHead,
        commit_id: reviewHead,
        created_at: "2026-08-31T10:02:00Z",
      }],
      failOnPost: true,
    });
    expect(noRequestMarkerInlineFinding.status).toBe(1);
    expect(`${noRequestMarkerInlineFinding.stdout}${noRequestMarkerInlineFinding.stderr}`).toContain(
      "CodeRabbit posted current-head review findings",
    );

    const reanchoredOldInlineFinding = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: codeRabbitRequestComments(),
      firstReviews: [{
        id: 7001,
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "APPROVED",
        submitted_at: "2026-08-31T10:02:00Z",
      }],
      inlineComments: [{
        user: { login: "coderabbitai[bot]" },
        original_commit_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        commit_id: reviewHead,
        created_at: "2026-08-31T10:02:00Z",
      }],
      failOnPost: true,
    });
    expect(reanchoredOldInlineFinding.status).toBe(0);

    const preRequestInlineFinding = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: codeRabbitRequestComments(),
      firstReviews: [{
        id: 7001,
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "APPROVED",
        submitted_at: "2026-08-31T10:02:00Z",
      }],
      inlineComments: [{
        user: { login: "coderabbitai[bot]" },
        original_commit_id: reviewHead,
        commit_id: reviewHead,
        created_at: "2026-08-31T09:59:59Z",
      }],
      failOnPost: true,
    });
    expect(preRequestInlineFinding.status).toBe(1);
    expect(preRequestInlineFinding.stdout).toContain("CodeRabbit posted current-head review findings");

    const reviewSubmission = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: codeRabbitRequestComments(),
      firstReviews: [{
        id: 7001,
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "APPROVED",
        submitted_at: "2026-08-31T10:03:00Z",
      }],
      failOnPost: true,
    });
    expect(reviewSubmission.status).toBe(0);

    const humanImitation = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({ user: { login: "ibboabdoli-ai" } })],
      failOnPost: true,
    });
    expect(humanImitation.status).toBe(1);

    const wrongBot = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({ user: { login: "other-review-bot[bot]" } })],
      failOnPost: true,
    });
    expect(wrongBot.status).toBe(1);

    const proseWithoutProviderMarker = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: `Final exact-head review is complete for ${reviewHead}.\n\nI found no issues.`,
      })],
      failOnPost: true,
    });
    expect(proseWithoutProviderMarker.status).toBe(1);

    const malformedProviderMarker = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: cleanCodeRabbitBody(reviewHead, `<!-- CodeRabbit review command invocation: v2:${"A".repeat(64)} -->`),
      })],
      failOnPost: true,
    });
    expect(malformedProviderMarker.status).toBe(1);

    const untrustedRequestMarker = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [
        { ...codeRabbitRequestComments()[0], user: { login: "ibboabdoli-ai" } },
        cleanCodeRabbitFinalComment(),
      ],
      failOnPost: true,
    });
    expect(untrustedRequestMarker.status).toBe(1);

    const inexactRequestMarker = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [
        {
          ...codeRabbitRequestComments()[0],
          body: `<!-- proffera-coderabbit-final-review-request:${reviewHead} -->`,
        },
        cleanCodeRabbitFinalComment(),
      ],
      failOnPost: true,
    });
    expect(inexactRequestMarker.status).toBe(1);

    const oldHead = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const staleComment = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: cleanCodeRabbitBody(oldHead),
      })],
      failOnPost: true,
    });
    expect(staleComment.status).toBe(1);

    const editedPreRequestComment = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        created_at: "2026-08-31T09:59:00Z",
        updated_at: "2026-08-31T10:03:00Z",
      })],
      failOnPost: true,
    });
    expect(editedPreRequestComment.status).toBe(1);

    const rateLimit = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), {
        id: 14,
        user: { login: "coderabbitai[bot]" },
        body: "Review limit reached",
        created_at: "2026-08-31T10:03:00Z",
        updated_at: "2026-08-31T10:03:00Z",
      }],
      failOnPost: true,
    });
    expect(rateLimit.status).toBe(1);

    const incompleteFinalResult = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: `${cleanCodeRabbitBody()}\n\nAction not completed: review incomplete`,
      })],
      failOnPost: true,
    });
    expect(incompleteFinalResult.status).toBe(1);

    const nonSeparateDecision = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: `${codeRabbitInvocationMarker}\nFinal exact-head review is complete for ${reviewHead}. I found no issues.`,
      })],
      failOnPost: true,
    });
    expect(nonSeparateDecision.status).toBe(1);

    const inexactCompletionSentence = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment({
        body: `${codeRabbitInvocationMarker}\nFinal exact-head review is complete for ${reviewHead}, but more work remains.\n\nI found no issues.`,
      })],
      failOnPost: true,
    });
    expect(inexactCompletionSentence.status).toBe(1);

    const genericSummary = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), {
        id: 15,
        user: { login: "coderabbitai[bot]" },
        body: `Reviewed ${reviewHead}. Dependency scope looks focused.`,
        created_at: "2026-08-31T10:03:00Z",
      }],
      failOnPost: true,
    });
    expect(genericSummary.status).toBe(1);

    const changedHead = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment()],
      headAfterLoopCheck: oldHead,
      failOnPost: true,
    });
    expect(changedHead.status).toBe(1);
    expect(`${changedHead.stdout}${changedHead.stderr}`).toContain("clean CodeRabbit comment became stale");

    const blockingChanges = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment()],
      firstReviews: [{
        id: 7002,
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "CHANGES_REQUESTED",
        submitted_at: "2026-08-31T10:04:00Z",
      }],
      failOnPost: true,
    });
    expect(blockingChanges.status).toBe(1);
    expect(`${blockingChanges.stdout}${blockingChanges.stderr}`).toContain("CodeRabbit changes remain requested for current head");

    const reviewRace = runCiReviewFixture({
      changedFiles: ".github/workflows/ci.yml",
      comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment()],
      firstReviews: [],
      laterReviews: [{
        id: 7002,
        user: { login: "coderabbitai[bot]" },
        commit_id: reviewHead,
        state: "CHANGES_REQUESTED",
        submitted_at: "2026-08-31T10:04:00Z",
      }],
      failOnPost: true,
    });
    expect(reviewRace.status).toBe(1);
    expect(`${reviewRace.stdout}${reviewRace.stderr}`).toContain("CodeRabbit changes were recorded before clean-comment acceptance");
  }, 120000);

  it("treats a genuine timeout or a clean Codex review as non-authorizing", () => {
    for (const comments of [[], codeRabbitRequestComments(), fallbackComments(), timeoutFallbackComments(), [...fallbackComments(), cleanCodexComment()]]) {
      const result = runCiReviewFixture({ changedFiles: largeSafeChange(), comments, reactions: cleanCodexReaction(), failOnPost: true });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Refused: no acceptable exact-head review decision within the gate window.");
    }
  }, 30000);

  function quotaComments() {
    return [...codeRabbitRequestComments(), {
      id: 11,
      updated_at: "2026-08-31T10:01:00Z",
      user: { login: "coderabbitai[bot]" },
      body: [codeRabbitInvocationMarker, "<summary>Action not completed</summary>", "Review rate limited.", "<!-- CodeRabbit quota exact-head: " + reviewHead + " -->"].join("\n"),
      created_at: "2026-08-31T10:01:00Z",
    }];
  }

  function reviewForge(overrides: Record<string, unknown> = {}) {
    return {
      id: 20,
      user: { login: "reviewforge-ibbo-dev[bot]" },
      commit_id: reviewHead,
      state: "APPROVED",
      submitted_at: "2026-08-31T10:03:00Z",
      body: "<!-- reviewforge-fallback-approval:" + reviewHead + " -->\n<!-- reviewforge-full-coverage:" + reviewHead + ":" + largeSafeChange().split("\n").length + " -->\n## ReviewForge AI review\n\nFull review coverage: " + largeSafeChange().split("\n").length + " eligible file(s); 0 generated or non-code file(s) ignored. Review summary.\n\n0 actionable finding(s). AI suggestions may contain mistakes; verify before merging.",
      ...overrides,
    };
  }

  it("holds ReviewForge fallback even with otherwise qualifying exact-head bot evidence while independent source verification is unavailable", () => {
    const base = { changedFiles: largeSafeChange(), comments: quotaComments(), firstReviews: [reviewForge()], failOnPost: true };
    const sourceMarker = "<!-- reviewforge-source:v1:" + reviewHead + ":" + "b".repeat(40) + ":" + "c".repeat(40) + ":" + "d".repeat(64) + " -->";
    const shapeOnlyReview = reviewForge({ body: reviewForge().body.toString().replace("## ReviewForge AI review", sourceMarker + "\n## ReviewForge AI review") });
    for (const fixture of [base, { ...base, firstReviews: [shapeOnlyReview] }]) {
      const held = runCiReviewFixture(fixture);
      expect(held.status, held.stdout + held.stderr).toBe(1);
      expect(held.stdout).toContain("ReviewForge fallback held until independent exact head/base/merge-base and full coverage verification is available;");
      expect(held.stdout).toContain("Refused: no acceptable exact-head review decision within the gate window.");
    }

    const contradictory = reviewForge({
      body: reviewForge().body.toString().replace("Review summary.", "Review summary.\n2 actionable finding(s)."),
    });
    const stillWaiting = runCiReviewFixture({ ...base, firstReviews: [contradictory] });
    expect(stillWaiting.status).toBe(1);
    expect(stillWaiting.stdout).not.toContain("ReviewForge fallback held until independent");
    expect(stillWaiting.stdout).toContain("Refused: no acceptable exact-head review decision within the gate window.");

    for (const delta of [
      { comments: fallbackComments() },
      { firstReviews: [] },
      { firstReviews: [reviewForge({ user: { login: "untrusted[bot]" } })] },
      { firstReviews: [reviewForge({ commit_id: "b".repeat(40) })] },
      { firstReviews: [reviewForge({ submitted_at: "2026-08-31T10:00:30Z" })] },
      { firstReviews: [reviewForge({ id: 21, state: "DISMISSED" })] },
      { firstReviews: [reviewForge({ body: reviewForge().body.toString().replace("reviewforge-full-coverage", "reviewforge-partial-coverage") })] },
      { firstReviews: [reviewForge({ body: reviewForge().body.toString().replace(reviewHead + ":12", reviewHead + ":1") })] },
      { firstReviews: [reviewForge({ body: reviewForge().body.toString().replace("0 actionable", "1 actionable") })] },
      { changedFiles: largeSafeChange() + "\nsrc/app/en/privacy/page.tsx", reportedFileCount: 12 },
      { reportedFileCount: 3001 },
      { headAfterLoopCheck: "b".repeat(40) },
      { inlineComments: [{ user: { login: "reviewforge-ibbo-dev[bot]" }, commit_id: reviewHead }] },
      { laterReviews: [reviewForge({ id: 21, state: "DISMISSED" })] },
      { laterReviews: [reviewForge(), { user: { login: "coderabbitai[bot]" }, commit_id: reviewHead, state: "CHANGES_REQUESTED", submitted_at: "2026-08-31T10:04:00Z" }] },
    ]) {
      const refused = runCiReviewFixture({ ...base, ...delta });
      expect(refused.status, JSON.stringify(delta) + "\n" + refused.stdout + refused.stderr).toBe(1);
    }
  }, 60000);

  it("continues the same polling window for a later exact-head CodeRabbit approval when ReviewForge is on hold", () => {
    const laterPrimary = {
      id: 7003, user: { login: "coderabbitai[bot]" }, commit_id: reviewHead,
      state: "APPROVED", submitted_at: "2026-08-31T10:06:00Z",
    };
    const result = runCiReviewFixture({
      changedFiles: largeSafeChange(), comments: quotaComments(), firstReviews: [reviewForge()],
      reviewsAfterHold: [reviewForge(), laterPrimary], failOnPost: true,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("continuing bounded CodeRabbit polling.");
    expect(result.stdout).toContain("CodeRabbit completed a non-blocking review for the current head.");
  });

  it("discards a changed valid provisional quota receipt and polls for primary evidence only", () => {
    const comments = quotaComments();
    const laterPrimary = {
      id: 7003, user: { login: "coderabbitai[bot]" }, commit_id: reviewHead,
      state: "APPROVED", submitted_at: "2026-08-31T10:06:00Z",
    };
    const fixture = {
      changedFiles: largeSafeChange(), comments, firstReviews: [reviewForge()], failOnPost: true,
      commentsOnFirstReread: [...comments, {id: 44, user: {login: "coderabbitai[bot]"},
        body: "Documentation analysis note", created_at: "2026-08-31T10:05:00Z", updated_at: "2026-08-31T10:05:00Z"}],
    };
    const later = runCiReviewFixture({ ...fixture, reviewsAfterHold: [reviewForge(), laterPrimary] });
    expect(later.status, later.stdout + later.stderr).toBe(0);
    expect(later.stdout).toContain("Changed preliminary quota receipt discarded");
    expect(later.stdout).toContain("CodeRabbit completed a non-blocking review for the current head.");
    const held = runCiReviewFixture(fixture);
    expect(held.status, held.stdout + held.stderr).toBe(1);
    expect(held.stdout).toContain("no acceptable exact-head review decision within the gate window");
    const missing = runCiReviewFixture({ ...fixture, commentsOnFirstReread: codeRabbitRequestComments() });
    expect(missing.status, missing.stdout + missing.stderr).toBe(1);
    expect(missing.stdout).toContain("quota evidence disappeared or could not be read");
  }, 60000);

  it("honors formal dismissal on both CI evidence routes, including a changed decision on reread", () => {
    const dismissed = { id: 21, user: { login: "coderabbitai[bot]" }, commit_id: reviewHead,
      state: "DISMISSED", submitted_at: "2026-08-31T10:04:00Z" };
    const primary = { changedFiles: largeSafeChange(), comments: [...codeRabbitRequestComments(), cleanCodeRabbitFinalComment()] };
    const fallback = { changedFiles: largeSafeChange(), comments: quotaComments(), firstReviews: [reviewForge()] };
    for (const fixture of [
      { ...primary, firstReviews: [dismissed] },
      { ...primary, laterReviews: [dismissed] },
      { ...fallback, firstReviews: [reviewForge(), dismissed] },
      { ...fallback, laterReviews: [reviewForge(), dismissed] },
    ]) {
      const result = runCiReviewFixture({ ...fixture, failOnPost: true });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("Refused: current-head CodeRabbit formal decision is dismissed or unavailable.");
    }
  });

  it("keeps bounded polling and makes timeouts non-authorizing", () => {
    const gate = ciReviewGateShellBlock();
    const policy = source("AGENTS.md");
    expect(gate).toContain("for attempt in $(seq 1 40)");
    expect(gate).not.toContain('codex_marker=');
    expect(gate).not.toContain('fallback_active=true');
    expect(gate).toContain("CodeRabbit quota exact-head:");
    expect(gate).toContain("reviewforge-full-coverage:");
    expect(gate).toContain("sensitive path:");
    expect(gate).toContain("3000-file API limit");
    expect(policy).toContain("CodeRabbit remains the primary provider for risk-routed final PR review.");
    expect(policy).toContain("clean Codex results and green tests cannot satisfy the review gate.");
  });
});
