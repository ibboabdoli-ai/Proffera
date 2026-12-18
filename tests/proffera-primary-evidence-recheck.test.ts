import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/proffera-automerge.yml', 'utf8');
const script = workflow.split('        run: |\n')[1]!.split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
const head = 'a'.repeat(40);
const liveApproval = {id: 1, user: {login: 'coderabbitai[bot]'}, commit_id: head, state: 'APPROVED'};
const liveComment = {id: 2, user: {login: 'coderabbitai[bot]'}, body: 'Synthetic current-head clean review receipt'};
const trustedRequest = {id: 3, user: {login: 'github-actions[bot]'}, body: `<!-- proffera-coderabbit-final-review-request:${head} -->\n@coderabbitai review`};
const liveInline = {id: 4, user: {login: 'coderabbitai[bot]'}, original_commit_id: head, body: 'Synthetic review finding'};
const unrelated = {id: 5, user: {login: 'someone'}, body: 'Unrelated issue comment'};

const stream = (rows: unknown) => Array.isArray(rows) ? rows.map(row=>JSON.stringify(row)).join("\n") : String(rows);

function run(route: 'approval'|'clean-comment', options: {
  reviews?: unknown; comments?: unknown; inline?: unknown; fail?: string; omitSnapshot?: boolean;
} = {}) {
  const functions = ['primary_coderabbit_snapshot', 'primary_coderabbit_still_valid'].map(name => {
    const found = script.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'));
    expect(found).not.toBeNull();
    return found![0];
  });
  const result = spawnSync('bash', ['-c', [
    'set -euo pipefail', ...functions,
    'gh() {',
    '  case "$3" in',
    '    */reviews*) [ "$FAIL" != reviews ] || return 42; printf "%s" "$REVIEWS" ;;',
    '    */pulls/*/comments*) [ "$FAIL" != inline ] || return 42; printf "%s" "$INLINE" ;;',
    '    */issues/*/comments*) [ "$FAIL" != comments ] || return 42; printf "%s" "$COMMENTS" ;;',
    '    *) return 99 ;;',
    '  esac',
    '}',
    'coderabbit_marker="<!-- proffera-coderabbit-final-review-request:$head_sha -->"',
    'if [ "$OMIT_SNAPSHOT" = no ]; then',
    '  primary_review_snapshot="$(primary_coderabbit_snapshot "$primary_review_route" "$ORIGINAL_REVIEWS" "[]" "$ORIGINAL_COMMENTS")"',
    'fi',
    'if ! primary_coderabbit_still_valid; then exit 7; fi',
  ].join('\n')], {encoding:'utf8', env:{
    ...process.env, REPOSITORY:'example/test', pr_number:'11', head_sha:head, primary_review_route:route,
    OMIT_SNAPSHOT:options.omitSnapshot?'yes':'no', FAIL:options.fail??'',
    ORIGINAL_REVIEWS:JSON.stringify(route==='approval'?[liveApproval]:[]),
    ORIGINAL_COMMENTS:JSON.stringify(route==='clean-comment'?[liveComment,trustedRequest]:[]),
    REVIEWS:stream(options.reviews??(route==='approval'?[liveApproval]:[])),
    INLINE:stream(options.inline??[]),
    COMMENTS:stream(options.comments??[liveComment,trustedRequest]),
  }});
  expect(result.error).toBeUndefined();
  return result.status;
}

describe('positive primary evidence immediately before the exact-head merge', () => {
  it('still accepts the existing unchanged primary routes without another provider', () => {
    expect(run('approval')).toBe(0);
    expect(run('clean-comment', {comments:[liveComment,trustedRequest,unrelated]})).toBe(0);
  });
  it.each([
    [], [{...liveApproval,state:'DISMISSED'}], [{...liveApproval,state:'CHANGES_REQUESTED'}],
    [{...liveApproval,commit_id:'b'.repeat(40)}], ['bad transport data'],
  ].map(reviews=>({reviews})))('refuses primary approval when fresh evidence is no longer the accepted record (%j)', ({reviews}) => {
    expect(run('approval', {reviews})).toBe(7);
  });
  it('refuses a missing or edited clean receipt or missing trusted request', () => {
    expect(run('clean-comment', {comments:[trustedRequest]})).toBe(7);
    expect(run('clean-comment', {comments:[liveComment]})).toBe(7);
    expect(run('clean-comment', {comments:[{...liveComment,body:'Later edit'},trustedRequest]})).toBe(7);
  });
  it('refuses new primary findings, unavailable evidence or absent accepted snapshot', () => {
    expect(run('approval', {inline:[liveInline]})).toBe(7);
    expect(run('approval', {fail:'reviews'})).toBe(7);
    expect(run('approval', {fail:'inline'})).toBe(7);
    expect(run('clean-comment', {fail:'comments'})).toBe(7);
    expect(run('approval', {omitSnapshot:true})).toBe(7);
  });
  it('checks evidence after owner and thread revalidation, before the match-head merge', () => {
    const recheck=script.indexOf('if ! primary_coderabbit_still_valid; then');
    expect(recheck).toBeGreaterThan(script.lastIndexOf('if ! review_threads_resolved; then'));
    expect(recheck).toBeGreaterThan(script.indexOf('Fresh exact-head owner authorization revalidated'));
    expect(recheck).toBeLessThan(script.indexOf('merge_output="$(gh pr merge'));
  });
});
