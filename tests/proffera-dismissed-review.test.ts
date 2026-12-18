import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/proffera-automerge.yml', 'utf8');
const script = workflow.split('        run: |\n')[1]!.split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const decision = (state: string, id = 1, changes = {}) => ({
  id, state, submitted_at: '2026-01-01T00:00:00Z', user: { login: 'coderabbitai[bot]' }, commit_id: head, ...changes,
});
function eligibility(input: unknown) {
  const predicate = script.match(/^primary_coderabbit_not_dismissed\(\) \{[\s\S]*?^\}/m);
  expect(predicate).not.toBeNull();
  const result = spawnSync('bash', ['-c', [
    'set -euo pipefail', predicate![0],
    'if ! primary_coderabbit_not_dismissed "$REVIEW_FIXTURES"; then exit 7; fi',
  ].join('\n')], {encoding:'utf8', env:{...process.env, head_sha:head, REVIEW_FIXTURES:JSON.stringify(input)}});
  expect(result.error).toBeUndefined();
  return result.status;
}

describe('latest formal exact-head primary decision', () => {
  it('blocks dismissal with no fresh formal replacement', () => {
    expect(eligibility([decision('DISMISSED')])).toBe(7);
    expect(eligibility([decision('APPROVED'), decision('DISMISSED', 2)])).toBe(7);
    expect(eligibility([decision('DISMISSED'), decision('COMMENTED', 2)])).toBe(7);
  });
  it('allows a new exact-head formal approval without a second provider', () => {
    expect(eligibility([decision('DISMISSED'), decision('APPROVED', 2)])).toBe(0);
    expect(eligibility([decision('DISMISSED', 3), decision('APPROVED', 2, { submitted_at:'2026-01-02T00:00:00Z' })])).toBe(0);
  });
  it('scopes evidence to the exact SHA and actual provider, and fails closed on bad evidence', () => {
    expect(eligibility([{...decision('DISMISSED'), commit_id:other}])).toBe(0);
    expect(eligibility([decision('DISMISSED', 2, { user:{login:'another[bot]'} })])).toBe(0);
    expect(eligibility([])).toBe(0);
    for (const invalid of [null, {}, ['bad'], [decision('APPROVED', 0)], [decision('DISMISSED', 1, { submitted_at:null })]]) {
      expect(eligibility(invalid)).toBe(7);
    }
  });
  it('requires the predicate on initial, reread and final evidence before acceptance or merge', () => {
    const initial = script.indexOf('if ! primary_coderabbit_not_dismissed "$reviews_json"; then');
    const reread = script.indexOf('if ! primary_coderabbit_not_dismissed "$guard_reviews_json"; then');
    const final = script.indexOf('if ! primary_coderabbit_not_dismissed "$final_reviews_json"; then');
    expect(initial).toBeGreaterThan(0);
    expect(initial).toBeLessThan(script.indexOf('if [ -n "$latest_changes" ]; then'));
    expect(reread).toBeGreaterThan(initial);
    expect(reread).toBeLessThan(script.indexOf('primary_review_route=clean-comment'));
    expect(final).toBeGreaterThan(reread);
    expect(final).toBeLessThan(script.indexOf('merge_output="$(gh pr merge'));
  });
});

it('does not let informational completion replace a dismissed formal decision', () => {
  const predicate = script.match(/^primary_coderabbit_not_dismissed\(\) \{[\s\S]*?^\}/m)?.[0] ?? '';
  const begin = script.indexOf('  reviews_json="$(gh api');
  const end = script.indexOf('  else\n    # A missing CodeRabbit review', begin);
  expect(begin).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(begin);
  const marker = '<!-- proffera-coderabbit-final-review-request:' + head + ' -->';
  const timeline = [
    {user:{login:'github-actions[bot]'}, body:marker+'\n@coderabbitai review', created_at:'2026-01-01T00:00:00Z'},
    {user:{login:'coderabbitai[bot]'}, body:'<!-- CodeRabbit review command invocation: v2:'+'f'.repeat(64)+' -->\nFinal exact-head review is complete for '+head+'.\nI found no issues.', created_at:'2026-01-02T00:00:00Z'},
  ];
  const run = (reviews: unknown[]) => spawnSync('bash', ['-c', [
    'set -euo pipefail', predicate, 'summary() { :; }', 'refuse() { exit 7; }',
    'gh() { case "$*" in',
    '  */reviews\\?*) printf "%s" "$MOCK_REVIEWS" ;;',
    '  */issues/*/comments\\?*) printf "%s" "$MOCK_TIMELINE" ;;',
    '  */pulls/*/comments\\?*) : ;;',
    '  *".head.sha"*) printf "%s" "$head_sha" ;;',
    '  *) return 99 ;;',
    'esac; }',
    script.slice(begin, end), '  else exit 8; fi', 'printf "%s" "$primary_review_route"',
  ].join('\n')], {encoding:'utf8', env:{
    ...process.env, head_sha:head, REPOSITORY:'example/test', pr_number:'11',
    MOCK_REVIEWS:reviews.map(row=>JSON.stringify(row)).join('\n'), MOCK_TIMELINE:timeline.map(row=>JSON.stringify(row)).join('\n'),
  }});
  const noFormal = run([]);
  expect([noFormal.status, noFormal.stdout]).toEqual([0, 'clean-comment']);
  const dismissed = run([decision('DISMISSED')]);
  expect([dismissed.status, dismissed.stdout]).toEqual([7, '']);
});
