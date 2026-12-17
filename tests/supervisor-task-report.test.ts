import { describe, expect, it } from "vitest";
// @ts-expect-error Standalone Node scripts have no declaration files.
import { taskReport } from "../scripts/supervisor-task-report.mjs";
// @ts-expect-error Use the actual durable record and PR formats.
import { REQUIRED_CHECKS, taskPrBody, taskStateBody } from "../scripts/supervisor-worker-handoff.mjs";

const repository = "ibboabdoli-ai/Proffera";
const owner = {login: "ibboabdoli-ai"};
const base = "a".repeat(40), head = "b".repeat(40), merge = "c".repeat(40);
const packet = {
  repository, supervisor_issue: 548, task_id: "SUP-TEST-1", task_title: "Check status",
  task_goal: "Read task state", graph_path: "example/report", base_sha: base, branch: "work/proffera-example",
  allowed_paths: ["src/example/"], forbidden_paths: ["src/private/"], required_checks: REQUIRED_CHECKS,
  risk_class: 2, production_mutation_allowed: false, merge_allowed: false, auto_merge_allowed: false,
};
const pr = {number: 7, user: owner, state: "open", draft: false, labels: [], body: taskPrBody(packet),
  head: {ref: packet.branch, sha: head, repo: {full_name: repository}}, base: {ref: "main", sha: base}};
const run = {id: 11, created_at: "2026-09-11T00:00:00Z", status: "completed", conclusion: "success",
  event: "pull_request", head_sha: head};
const green = ["CI", "CodeQL", "Targeted CI shadow", "Production base health"].map(name => ({...run, name}));
const state = (name: string, linked = true, reason = "test") => ({
  id: 2, user: {login: "github-actions[bot]"}, body: taskStateBody({packet, state: name, run_id: "42", reason,
    ...(linked ? {pr_number: 7, head_sha: head} : {})}),
});
const ready = state("READY_FOR_SUPERVISOR");
const request = {id: 1, user: owner, body: pr.body};

function report({comments = [ready], pull = pr as object | null, runs = green as object[],
  jobs = [] as object[], labels = [] as object[], open = [] as object[], main = base} = {}) {
  const unexpected: string[] = [];
  const output = taskReport((endpoint: string) => {
    const path = endpoint.replace("repos/" + repository + "/", "").split("?")[0];
    switch (path) {
      case "issues/548/comments": return comments;
      case "issues/548": return {labels};
      case "commits/main": return {sha: main};
      case "pulls": return endpoint.includes("state=open") ? open : pull ? [pull] : [];
      case "pulls/7": return pull;
      case "actions/runs/42/jobs": return {jobs};
      case "actions/runs":
      case "actions/workflows/production-health.yml/runs": return {workflow_runs: runs};
      default: unexpected.push(endpoint); throw new Error("Unexpected read");
    }
  });
  expect(unexpected).toEqual([]);
  return output;
}

describe("Supervisor task report", () => {
  it("uses the current PR head and never carries an old approval wait forward", () => {
    expect(report({pull: {...pr, head: {...pr.head, sha: merge}}})).toContain("Tests pending · Next: Supervisor\n  Why: Stale head evidence");
    expect(report({runs: green.map(r => ({...r, head_sha: base}))})).not.toContain("Ibbo");
    expect(report({runs: [...green, {...green[0], id: 12, conclusion: "failure"}]})).toContain("CI failed");
    expect(report({runs: [{...green[0], status: "in_progress", conclusion: null}]})).toContain("Tests pending · Next: External");
  });

  it("shows owner wait only for the ready checkpoint with current checks and a missing owner label", () => {
    expect(report()).toContain("Waiting for owner approval · Next: Ibbo");
    expect(report({pull: {...pr, labels: [{name: "ibbo-approved"}]}})).toContain("Next: Supervisor");
    expect(report({comments: [state("CHECKS_PENDING")]})).not.toContain("Ibbo");
    expect(report({pull: {...pr, body: "missing"}})).not.toContain("Ibbo");
    expect(report({runs: []})).not.toContain("Ibbo");
    expect(report({pull: {...pr, draft: true}})).toContain("Waiting · Next: Worker");
  });

  it("collapses identical deliveries but refuses conflicting records, forged actors and missing evidence", () => {
    const output = report({comments: [request, request, ready, ready], open: [pr]});
    expect(output.match(/SUP-TEST-1/g)).toHaveLength(1);
    expect(output.match(/#7 /g)).toHaveLength(1);
    expect(report({comments: [ready, {...ready, id: 3}]})).toContain("Unknown · Next: Unknown");
    expect(report({comments: [{...ready, user: owner}]})).not.toContain("Ibbo");
    expect(report({pull: null})).toContain("Unknown · Next: Unknown");
    expect(report({pull: {...pr, head: {...pr.head, repo: {full_name: "fork/Proffera"}}}})).not.toContain("Ibbo");
  });

  it("does not mistake a dispatch for running, or echo arbitrary blocker text", () => {
    const input = {comments: [request, state("TASK_CREATED", false)], pull: null};
    expect(report(input)).toContain("Blocked · Next: Supervisor\n  Why: Dispatch stopped");
    const worker = {name: "Run bounded Codex Worker", run_id: 42, status: "in_progress",
      steps: [{name: "Run one bounded implementation Worker", status: "in_progress"}]};
    expect(report({...input, jobs: [worker]})).toContain("Running · Next: Worker");
    expect(report({...input, jobs: [{...worker, status: "queued"}]})).toContain("Waiting · Next: External");
    const blocked = report({comments: [request, state("TASK_BLOCKED", false, "private text")], pull: null});
    expect(blocked).toContain("Why: Unknown");
    expect(blocked).not.toContain("private text");
  });

  it("prefers a matching manual merge to old dispatch failure, distinguishing exact Production proof", () => {
    const input = {comments: [request, state("TASK_BLOCKED", false)], pull: {...pr, body: "Task/issue: SUP-TEST-1",
      state: "closed", merged_at: run.created_at, merge_commit_sha: merge}};
    const health = {...run, head_branch: "main", event: "push", head_sha: merge};
    expect(report(input)).toContain("Merged · Next: Supervisor\n  Why: Publication unknown");
    expect(report({...input, runs: [health]})).toContain("Published");
    for (const change of [{event: "workflow_dispatch"}, {head_sha: head}, {event: "schedule"}, {head_branch: "other"}]) {
      expect(report({...input, runs: [{...health, ...change}]})).not.toContain("Published");
    }
    expect(report({...input, runs: [health, {...health, id: 12, conclusion: "failure"}]})).not.toContain("Published");
    expect(report({...input, pull: {...input.pull, body: "Task/issue: OTHER"}})).not.toContain("Merged");
  });

  it("never treats a failed page read as an empty board", () => {
    expect(() => taskReport(() => { throw new Error("unavailable"); })).toThrow("Incomplete");
  });

  it("keeps an unbound legacy PR separate and compares bootstrap to live main", () => {
    const output = report({comments: [], open: [pr], main: merge});
    expect(output).toContain("#7 @ bbbbbbbbbbbb");
    expect(output).toContain("Baseline differs from main");
    expect(output).not.toContain("SUP-TEST-1");
    expect(report({comments: [], open: [pr], main: merge, runs: [{...green[0], conclusion: "cancelled"}]}))
      .toContain("CI cancelled");
  });
});
