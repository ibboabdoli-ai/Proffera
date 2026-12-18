import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
const automerge = readFileSync(join(process.cwd(), ".github/workflows/proffera-automerge.yml"), "utf8");

describe("quota-only AI review fallback", () => {
  it("keeps CI and automerge on the exact-head ReviewForge quota policy", () => {
    for (const source of [workflow, automerge]) {
      expect(source).toContain("CodeRabbit quota exact-head:");
      expect(source).toContain('select(.user.login == "reviewforge-ibbo-dev[bot]")');
      expect(source).toContain("reviewforge-full-coverage:");
      expect(source).not.toContain("codex_clean_comment_count=");
      expect(source).not.toContain("Codex fallback is allowed");
    }
    expect(workflow).toContain("ReviewForge cannot clear them.");
    expect(automerge).toContain('reviewforge_fallback_used" != "yes"');
    expect(automerge).toContain("HUMAN_APPROVER: ibboabdoli-ai");
  });
});
