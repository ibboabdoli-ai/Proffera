// Read-only projection of #548. Import only the handoff's pure packet/state helpers.
// Never echo issue text, job output, or arbitrary reasons into the operator's terminal.
import {
  DISPATCH_ENABLE_LABEL, EXPECTED_REPOSITORY, SUPERVISOR_ISSUE, TASK_PACKET_MARKER,
  TRUSTED_SUPERVISOR_ACTOR, parseTaskPacketComment, parseTaskStateBody, validateTaskStateBinding,
} from "./supervisor-worker-handoff.mjs";

const root = `repos/${EXPECTED_REPOSITORY}`;
const board = `issues/${SUPERVISOR_ISSUE}`;
const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const unknown = ["Unknown", "Unknown", "Unknown"];
const pending = ["Tests pending", "Current checks incomplete", "External"];
const workerPR = pr => pr?.base?.ref === "main" && pr.head?.repo?.full_name === EXPECTED_REPOSITORY
  && pr.head.ref?.startsWith("work/proffera-") && Number.isSafeInteger(pr.number) && pr.number > 0;
const success = run => run?.status === "completed" && run.conclusion === "success";

// GitHub may return multiple attempts or superseded runs for the same head.
function latestRun(runs, matches) {
  if (!Array.isArray(runs)) return null;
  const relevant = runs.filter(matches);
  if (relevant.length === 1) return relevant[0];
  if (relevant.some(run => !Number.isSafeInteger(run.id) || !Number.isFinite(Date.parse(run.created_at)))) return null;
  return relevant.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0];
}

function merged(pr, get) {
  const commit = pr.merge_commit_sha;
  if (sha(commit)) {
    const runs = get(`actions/workflows/production-health.yml/runs?branch=main&head_sha=${commit}&per_page=100`);
    // Only these two events verify the deployed commit in production-health.yml.
    const latest = latestRun(runs?.workflow_runs, run => run.head_sha === commit && run.head_branch === "main"
      && ["push", "repository_dispatch"].includes(run.event));
    if (success(latest)) return ["Published", "Merged · Production verified at " + commit.slice(0, 12), "—"];
  }
  return ["Merged", "Publication unknown", "Supervisor"];
}

function beforePR(binding, body, enabled, get) {
  if (!binding) return unknown;
  if (["TASK_BLOCKED", "WORKER_BLOCKED"].includes(binding.state)) {
    if (/^- Reason: dispatch kill switch is OFF/m.test(body)) return ["Blocked", "Dispatch stopped", "Supervisor"];
    if (/^- Reason: existing authenticated Codex\/push dispatch capability is unavailable$/m.test(body))
      return ["Blocked", "Dispatch access unavailable", "Supervisor"];
    return ["Blocked", "Unknown", "Supervisor"];
  }
  if (!["TASK_CREATED", "TASK_DISPATCHED"].includes(binding.state)) return unknown;
  const jobs = get(`actions/runs/${binding.run_id}/jobs?filter=latest&per_page=100`)?.jobs;
  const worker = jobs?.find(job => String(job.run_id) === binding.run_id
    && /^(?:.* \/ )?Run bounded Codex Worker$/.test(job.name));
  if (worker?.status === "in_progress" && worker.steps?.some(step =>
    step.name === "Run one bounded implementation Worker" && step.status === "in_progress"))
    return ["Running", "Implementation in progress", "Worker"];
  if (enabled === false && binding.state === "TASK_CREATED" && !worker) return ["Blocked", "Dispatch stopped", "Supervisor"];
  if (worker?.status === "queued") return ["Waiting", "Worker queued", "External"];
  return unknown;
}

function openPR(pr, main, binding, body, get) {
  const head = pr.head.sha;
  if (!sha(head)) return unknown;
  if (binding?.head_sha && binding.head_sha !== head) return ["Tests pending", "Stale head evidence", "Supervisor"];
  const baseline = pr.body?.match(/^Bootstrap baseline: ([0-9a-f]{40})\s*$/mi)?.[1];
  if (baseline && sha(pr.base.sha) && baseline !== pr.base.sha) return ["Blocked", "Stale bootstrap baseline", "Worker"];
  if (binding?.state === "WORKER_BLOCKED") return ["Blocked", "Unknown", "Supervisor"];
  if (pr.draft) return ["Waiting", "Draft PR", "Worker"];
  const runs = get(`actions/runs?head_sha=${head}&event=pull_request&per_page=100`)?.workflow_runs;
  if (!Array.isArray(runs)) return unknown;
  const required = ["CI", "CodeQL", "Targeted CI shadow", "Production base health"];
  const checks = required.map(name => latestRun(runs, run => run.head_sha === head && run.event === "pull_request" && run.name === name));
  const failures = {failure: "failed", timed_out: "timed out", cancelled: "cancelled"};
  const failed = checks.find(run => Object.hasOwn(failures, run?.conclusion));
  if (failed) return ["Blocked", failed.name + " " + failures[failed.conclusion], "Supervisor"];
  if (checks.some(run => ["queued", "in_progress", "waiting"].includes(run?.status))) return pending;
  if (!checks.every(success)) return checks.some(Boolean) || binding
    ? ["Tests pending", "Current evidence unknown", "Unknown"] : unknown;
  if (baseline && sha(main) && baseline !== main) return ["Waiting", "Baseline differs from main", "Supervisor"];
  if (!binding || binding.head_sha !== head || binding.pr_number !== pr.number) return unknown;
  if (binding.state === "REVIEW_PENDING") return ["Waiting", "Review pending", "External"];
  if (!["READY_FOR_SUPERVISOR", "CHECKS_PENDING", "WORKER_PR_OPENED"].includes(binding.state)) return unknown;
  // A missing label proves approval is outstanding. Its presence never proves approval.
  if (binding.state === "READY_FOR_SUPERVISOR" && body.split("\n").includes(`- Ready checkpoint: \`${binding.id}@${head}\``)
      && baseline === main && sha(main) && pr.base.sha === main && pr.draft === false) {
    const fresh = get("pulls/" + pr.number);
    if (fresh?.head?.sha !== head || fresh.state !== "open" || fresh.draft !== false
      || fresh.base?.sha !== main || fresh.body !== pr.body) return unknown;
    if (Array.isArray(fresh.labels) && !fresh.labels.some(label => label.name === "ibbo-approved"))
      return ["Waiting for owner approval", "Owner label missing", "Ibbo"];
  }
  return ["Waiting", "Supervisor review", "Supervisor"];
}

export function taskReport(read) {
  const get = path => {
    try { return read(root + "/" + path); } catch { return null; }
  };
  function pages(path) {
    const items = [];
    for (let page = 1; page <= 50; page++) {
      const part = get(path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
      if (!Array.isArray(part)) break;
      items.push(...part);
      if (part.length < 100) return items;
    }
    throw new Error("Incomplete GitHub evidence");
  }

  const tasks = new Map();
  function task(id) {
    if (!tasks.has(id)) tasks.set(id, {packets: [], states: new Map()});
    return tasks.get(id);
  }
  function addPacket(body, expectedId) {
    if (!body?.includes(TASK_PACKET_MARKER)) return;
    try {
      const packet = parseTaskPacketComment(body);
      if (expectedId && expectedId !== packet.task_id) return;
      task(packet.task_id).packets.push(packet);
    } catch { /* Invalid packets are not task identities. */ }
  }
  let snapshot;
  for (const {id, user, body} of pages(board + "/comments")) {
    if (user?.login === "github-actions[bot]" && Number.isSafeInteger(id)
        && body?.startsWith("<!-- proffera-supervisor-live-state -->\n")) snapshot = id;
    if (user?.login === TRUSTED_SUPERVISOR_ACTOR) addPacket(body);
    const key = body?.match(/^<!-- proffera-worker-task-state:([A-Z][A-Z0-9-]{1,63}) -->\n/)?.[1];
    if (key && user?.login === "github-actions[bot]" && Number.isSafeInteger(id)) {
      const states = task(key).states;
      states.set(id, states.has(id) && states.get(id) !== body ? null : body);
    }
  }
  const enabled = get(board)?.labels?.some(label => label.name === DISPATCH_ENABLE_LABEL);
  const main = get("commits/main")?.sha;
  const open = pages("pulls?state=open&base=main").filter(workerPR);
  const rows = [];
  const shown = new Set();
  function row(id, pr, [status, reason, owner]) {
    if (pr) shown.add(pr.number);
    const ref = pr ? `#${pr.number}` + (sha(pr.head.sha) ? " @ " + pr.head.sha.slice(0, 12) : "") : "";
    rows.push(`${[id, ref].filter(Boolean).join(" · ")}\n  ${status} · Next: ${owner}\n  Why: ${reason}`);
  }
  for (const [id, {packets, states}] of tasks) {
    const body = states.size === 1 ? [...states.values()][0] : null;
    if (states.size && !body) { row(id, null, unknown); continue; }
    const number = body && parseTaskStateBody(body).pr_number;
    if (number && !Number.isSafeInteger(number)) { row(id, null, unknown); continue; }
    const branch = body ? body.match(/^- Branch: `([\w/-]+)`$/m)?.[1] : packets[0]?.branch;
    if (!branch || (!body && packets.some(p => p.branch !== branch))) { row(id, null, unknown); continue; }
    // A manually completed task may still have a pre-dispatch record and no PR number.
    const candidates = number ? [get("pulls/" + number)] :
      get(`pulls?state=all&base=main&head=${TRUSTED_SUPERVISOR_ACTOR}:${encodeURIComponent(branch)}&per_page=100`);
    if (!Array.isArray(candidates) || candidates.length > 1 || (number && !candidates[0])) {
      row(id, null, unknown); continue;
    }
    const pr = candidates[0];
    if (pr && (!workerPR(pr) || pr.user?.login !== TRUSTED_SUPERVISOR_ACTOR || pr.head.ref !== branch
      || (number ? pr.number !== number : !pr.body?.split(/\r?\n/).some(line =>
        line === "Task ID: " + id || line === "Task/issue: " + id)))) { row(id, null, unknown); continue; }
    if (body && pr?.body?.includes(TASK_PACKET_MARKER)) addPacket(pr.body, id);
    let binding;
    for (const packet of body ? packets : []) {
      try { binding = {...validateTaskStateBinding({packet, body}), id}; break; }
      catch { /* Older packets may share this ID but have a different digest. */ }
    }
    if (body && !binding) { row(id, null, unknown); continue; }
    if (!pr) row(id, null, beforePR(binding, body, enabled, get));
    else if (pr.state === "closed" && pr.merged_at) row(id, pr, merged(pr, get));
    else if (pr.state === "closed" && pr.merged_at === null) row(id, pr, ["Blocked", "Closed without merge", "Supervisor"]);
    else row(id, pr, pr.state === "open" ? openPR(pr, main, binding, body, get) : unknown);
  }
  for (const pr of open) {
    if (!shown.has(pr.number)) row("", pr, openPR(pr, main, null, null, get));
  }
  const link = `https://github.com/${EXPECTED_REPOSITORY}/${board}` + (snapshot ? "#issuecomment-" + snapshot : "");
  return ["Supervisor · #548 · read only", ...(rows.length ? rows : ["No recorded tasks or open worker PRs"]), link].join("\n\n");
}
