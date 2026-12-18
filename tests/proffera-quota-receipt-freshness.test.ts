import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const script = readFileSync(".github/workflows/proffera-automerge.yml", "utf8")
  .split("        run: |\n")[1]!.split("\n").map(line => line.replace(/^ {10}/, "")).join("\n");
const sha = "a".repeat(40);
const request = "2026-01-01T00:00:00Z";
const quota = "2026-01-01T00:01:00Z";
const marker = "<!-- proffera-coderabbit-final-review-request:" + sha + " -->";
const requestRow = {id: 1, user: {login: "github-actions[bot]"}, created_at: request, updated_at: request,
  body: marker + "\n@coderabbitai review"};
const quotaRow = {id: 2, user: {login: "coderabbitai[bot]"}, created_at: quota, updated_at: quota,
  body: "<!-- CodeRabbit quota exact-head: " + sha + " -->"};
const initial = [requestRow, quotaRow];

function runChecks(final: unknown[], githubFailure = false, original: unknown[] = initial) {
  function extract(name: string) {
    const source = script.match(new RegExp("^" + name + "\\(\\) \\{[\\s\\S]*?^\\}", "m"))?.[0];
    expect(source).toBeTruthy();
    return source;
  }
  return spawnSync("bash", ["-c", [
    "set -euo pipefail", extract("reviewforge_quota_receipt_snapshot"), extract("reviewforge_quota_receipt_still_valid"),
    'gh() { if [ "$GH_FAIL" = "1" ]; then return 42; fi; printf "%s" "$MOCK_FINAL"; }',
    'reviewforge_quota_receipt="$(reviewforge_quota_receipt_snapshot "$MOCK_ORIGINAL")" || exit 8',
    "reviewforge_quota_receipt_still_valid || exit 7",
  ].join("\n")], {encoding: "utf8", env: {...process.env,
    GH_FAIL: githubFailure ? "1" : "0", REPOSITORY: "example/fixture", pr_number: "11",
    head_sha: sha, coderabbit_marker: marker, coderabbit_request_time: request, reviewforge_quota_time: quota,
    MOCK_ORIGINAL: JSON.stringify(original), MOCK_FINAL: final.map(row => JSON.stringify(row)).join("\n"),
  }});
}
describe("ReviewForge quota receipt remains valid through the final freshness check", () => {
  it("allows unchanged reviewed receipts regardless of order or a separate user discussion", () => {
    expect(runChecks([quotaRow, {id: 4, user: {login: "other"}, body: "Unrelated note"}, requestRow]).status).toBe(0);
  });
  it.each([[requestRow], [quotaRow], [], [{...requestRow, updated_at: quota}, quotaRow],
    [requestRow, {...quotaRow, updated_at: "2026-01-01T00:02:00Z"}]])(
      "holds when an initially accepted receipt is removed or changed", (...next) => {
        expect(runChecks(next).status).toBe(7);
      });
  it("holds if GitHub cannot return final evidence or the initial receipt is incomplete", () => {
    expect(runChecks(initial, true).status).toBe(7);
    expect(runChecks(initial, false, [requestRow]).status).toBe(8);
  });
  it("uses the workflow guard directly before merge; clean primary routes do not need a fallback receipt", () => {
    const guard = script.indexOf('if [ "${reviewforge_fallback_used:-no}" = "yes" ] && ! reviewforge_quota_receipt_still_valid; then');
    expect(guard).toBeGreaterThan(script.indexOf("Fresh exact-head owner authorization revalidated"));
    expect(guard).toBeGreaterThan(script.lastIndexOf("if ! review_threads_resolved; then"));
    expect(guard).toBeLessThan(script.indexOf('merge_output="$(gh pr merge'));
  });
});
