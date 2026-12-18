import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8").replaceAll("\r\n", "\n");
const ci = read(".github/workflows/ci.yml");
const wakeup = read(".github/workflows/proffera-final-gate-wakeup.yml");
const automerge = read(".github/workflows/proffera-automerge.yml");
const head = "a".repeat(40);
const otherHead = "b".repeat(40);
const official = (sha = head) =>
  `<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Another round soon, please!\n\n**Reviewed commit:** \`${sha.slice(0, 10)}\`\n\n<details>Additional review metadata</details>`;
const legacy = (sha = head) =>
  `Codex Review: Didn't find any major issues. Reviewed commit: ${sha.slice(0, 10)}`;

// Execute the jq filters extracted from the actual workflows, rather than
// copy a second implementation of the acceptance logic into the tests.
function extractJq(text: string, anchor: string, end: string) {
  const location = text.indexOf(anchor);
  expect(location).toBeGreaterThanOrEqual(0);
  const start = location + anchor.length;
  const close = text.indexOf(end, start);
  expect(close).toBeGreaterThan(start);
  return text.slice(start, close);
}
const wakeFilter = extractJq(
  wakeup,
  'reviewed_prefix="$(jq -rn --arg body "${EVENT_COMMENT_BODY:-}" \'',
  "\n            ')",
);

function runWake(body: string) {
  const result = spawnSync("jq", [
    "-rn", "--arg", "body", body, wakeFilter,
  ], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

describe("exact-head Codex review receipt recognition (#961)", () => {
  it("accepts the official receipt-prefixed comment and previous legacy form for wakeup parsing", () => {
    for (const body of [official(), legacy()]) {
      expect(runWake(body)).toBe(head.slice(0, 10));
    }
  });

  it("rejects spoofed, malformed, stale, and wrong-commit responses", () => {
    expect(runWake(official(otherHead))).toBe(otherHead.slice(0, 10));
    expect(runWake(official().replace(head.slice(0, 10), head + "c"))).toBe("");
    expect(runWake(official() + "\n\n**Reviewed commit:** `bbbbbbbbbb`")).toBe("");
    expect(runWake(official() + "\n\nReviewed commit: " + head + "c")).toBe("");
    expect(runWake(official() + "\n\nReviewed commit: INVALID")).toBe("");
    expect(runWake(official().replace("codex-review-receipt:v1", "codex-review-receipt:v2"))).toBe("");
    expect(runWake("Review completed\n" + official())).toBe("");
  });

  it("does not treat a clean comment as permission to ignore primary gates", () => {
    expect(ci).not.toContain("codex_clean_comment_count=");
    expect(ci).not.toContain("codex_marker=");
    expect(ci).toContain("reviewforge_quota_time");
    expect(automerge).not.toContain("codex_clean_comment_count=");
    expect(automerge).toContain("reviewforge_quota_time");
    expect(wakeup).toContain('EVENT_ACTOR:-}" = "chatgpt-codex-connector[bot]"');
    expect(wakeup).toContain("No trusted exact-head Codex request exists after the primary CodeRabbit request and before this result");
    expect(wakeup).toContain('[[ "$head_sha" != "$reviewed_prefix"* ]]');
  });
});
