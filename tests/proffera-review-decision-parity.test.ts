import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const repoFile = (name: string) => readFileSync(`.github/workflows/${name}.yml`, "utf8");
const ci = repoFile("ci").split("  e2e_public_smoke:\n")[1]!;
const merge = repoFile("proffera-automerge");
const sha = "a".repeat(40);
const time = "2026-03-02T00:00:00Z";
const row = (state: string, id: number, patch: Record<string, unknown> = {}) => ({
  id, commit_id: sha, submitted_at: time, user: { login: "coderabbitai[bot]" }, state, ...patch,
});
function extract(workflow: string, name: string) {
  const match = workflow.match(new RegExp("^          " + name + "\\(\\) \\{[\\s\\S]*?^          \\}", "m"));
  expect(match).not.toBeNull();
  return match![0].split("\n").map(line => line.slice(10)).join("\n");
}
function decisions(workflow: string, fixture: unknown) {
  const result = spawnSync("bash", ["-c", [
    "set -euo pipefail", extract(workflow, "primary_coderabbit_not_dismissed"),
    'primary_coderabbit_not_dismissed "$REVIEW_FIXTURE"',
  ].join("\n")], {encoding: "utf8", env: {...process.env,
    HEAD_SHA: sha, head_sha: sha, REVIEW_FIXTURE: JSON.stringify(fixture),
  }});
  expect(result.error).toBeUndefined();
  return result.status;
}
const cleanSelector = /clean_final_comment_count="\$\(jq -r --arg sha "\$(?:HEAD_SHA|head_sha)" --arg request_time "\$coderabbit_request_time" '([\s\S]*?)' <<< "\$comments_json"\)"/;

describe("current-head review admission parity", () => {
  it("uses byte-identical strict clean evidence in CI and automerge", () => {
    const ciClean = ci.match(cleanSelector)?.[1];
    const mergeClean = merge.match(cleanSelector)?.[1];
    expect(ciClean).toBeTruthy();
    expect(ciClean).toBe(mergeClean);
    expect(ciClean).toContain("CodeRabbit review command invocation");
    expect(ciClean).toContain("I found no issues");
    expect(ciClean).not.toContain("I found no material findings");
  });
  it("shares the exact formal-decision and quota receipt predicates", () => {
    for (const fn of ["primary_coderabbit_not_dismissed", "reviewforge_quota_receipt_snapshot"]) {
      expect(extract(ci, fn).replaceAll("$HEAD_SHA", "$head_sha")).toBe(extract(merge, fn));
    }
  });
  it.each([
    { name:"dismissal remains blocking", rows:[row("APPROVED",1),row("DISMISSED",2)], result:1 },
    { name:"a subsequent formal approval restores eligibility", rows:[row("DISMISSED",1),row("APPROVED",2)], result:0 },
    { name:"malformed terminal evidence is unavailable", rows:[row("APPROVED",0)], result:1 },
    { name:"a different head does not override the current review", rows:[row("DISMISSED",1,{commit_id:"b".repeat(40)}),row("APPROVED",2)], result:0 },
  ])("$name against both real predicates", ({rows,result}) => {
    expect(decisions(ci,rows)).toBe(result);
    expect(decisions(merge,rows)).toBe(result);
  });
  it("guards CI initial formal decision and both reread paths before acceptance", () => {
    const initial = ci.indexOf('if ! primary_coderabbit_not_dismissed "$reviews_json"; then');
    const clean = ci.indexOf('if ! primary_coderabbit_not_dismissed "$guard_reviews_json"; then');
    const quota = ci.indexOf('if ! primary_coderabbit_not_dismissed "$guard_reviews"; then');
    expect(initial).toBeGreaterThan(0);
    expect(initial).toBeLessThan(ci.indexOf('if [ "$terminal_count" -gt 0 ]; then'));
    expect(clean).toBeGreaterThan(initial);
    expect(clean).toBeLessThan(ci.indexOf('echo "CodeRabbit completed a clean exact-head PR comment'));
    expect(quota).toBeGreaterThan(clean);
    const fallbackHold = ci.indexOf('echo "Refused: no acceptable CodeRabbit decision; ReviewForge fallback held until independent exact head/base/merge-base and full coverage verification is available."');
    expect(quota).toBeLessThan(fallbackHold);
    expect(ci).not.toContain('echo "ReviewForge approved all');
    const finalReceipt = ci.indexOf('reviewforge_quota_receipt_snapshot "$guard_comments"');
    expect(finalReceipt).toBeGreaterThan(quota);
    expect(finalReceipt).toBeLessThan(fallbackHold);
  });
});
