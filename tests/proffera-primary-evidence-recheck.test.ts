import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/proffera-automerge.yml', 'utf8');
const script = workflow.split('        run: |\n')[1]!.split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
const head = 'a'.repeat(40);
const liveApproval = {id: 1, user: {login: 'coderabbitai[bot]'}, commit_id: head, state: 'APPROVED'};
const requestTime = '2026-03-02T10:00:00Z';
const receiptTime = '2026-03-02T10:01:00Z';
const invocation = '<!-- CodeRabbit review command invocation: v2:' + 'c'.repeat(64) + ' -->';
const liveComment = {id: 2, user: {login: 'coderabbitai[bot]'}, body: [
  invocation, 'Final exact-head review is complete for `' + head + '`.', 'I found no issues.',
].join('\n'), created_at: receiptTime, updated_at: receiptTime};
const trustedRequest = {id: 3, user: {login: 'github-actions[bot]'}, body: `<!-- proffera-coderabbit-final-review-request:${head} -->\n@coderabbitai review`, created_at: requestTime, updated_at: requestTime};
const liveInline = {id: 4, user: {login: 'coderabbitai[bot]'}, original_commit_id: head, body: 'Synthetic review finding'};
const unrelated = {id: 5, user: {login: 'someone'}, body: 'Unrelated issue comment'};
const unrelatedBot = {id: 5, user: {login: 'coderabbitai[bot]'}, body: invocation + '\nAnalysis note about documentation only', created_at: '2026-03-02T10:02:00Z'};
const benignHeadNote = {...unrelatedBot, id: 6, body: invocation + '\nDocumentation analysis for ' + head};
const relatedBot = {...unrelatedBot, id: 7, body: invocation + '\nAction not completed for ' + head};

const stream = (rows: unknown) => Array.isArray(rows) ? rows.map(row=>JSON.stringify(row)).join("\n") : String(rows);

function run(route: 'approval'|'clean-comment', options: {
  reviews?: unknown; comments?: unknown; inline?: unknown; fail?: string; omitSnapshot?: boolean; originalReviews?: unknown;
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
    ORIGINAL_REVIEWS:JSON.stringify(options.originalReviews??(route==='approval'?[liveApproval]:[])),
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
    expect(run('clean-comment', {comments:[liveComment,trustedRequest,unrelated,unrelatedBot,benignHeadNote]})).toBe(0);
  });
  it.each([
    [], [{...liveApproval,state:'DISMISSED'}], [{...liveApproval,state:'CHANGES_REQUESTED'}],
    [{...liveApproval,commit_id:'b'.repeat(40)}], ['bad transport data'],
  ].map(reviews=>({reviews})))('refuses primary approval when fresh evidence is no longer the accepted record (%j)', ({reviews}) => {
    expect(run('approval', {reviews})).toBe(7);
  });
  it('reevaluates one later canonical exact-head approval without replacing earlier evidence', () => {
    const earlier = {...liveApproval, submitted_at: receiptTime};
    const later = {...liveApproval, id: 8, submitted_at: '2026-03-02T10:04:00Z'};
    const archived = {...later, id: 9, commit_id: 'b'.repeat(40), state: 'DISMISSED'};
    expect(run('clean-comment', {reviews:[later, archived]})).toBe(0);
    expect(run('approval', {originalReviews:[earlier], reviews:[earlier,later]})).toBe(0);
    for (const reviews of [
      [earlier], [archived, {...later, submitted_at: requestTime}],
      [{...later, submitted_at: '2026-03-02T24:04:00Z'}],
      [{...later, id: 8.25}], [{...later, state:'DISMISSED'}], [{...later, state:'CHANGES_REQUESTED'}],
      [later,{...later,id:9}], [{...later, id:8},{...later,id:8}],
    ]) expect(run('clean-comment', {reviews})).toBe(7);
    expect(run('approval', {originalReviews:[earlier], reviews:[later]})).toBe(7);
    expect(run('clean-comment', {reviews:[later], comments:[liveComment,trustedRequest,relatedBot]})).toBe(7);
    expect(run('clean-comment', {reviews:[later], inline:[liveInline]})).toBe(7);
  });
  it('refuses a missing or edited clean receipt or missing trusted request', () => {
    expect(run('clean-comment', {comments:[trustedRequest]})).toBe(7);
    expect(run('clean-comment', {comments:[liveComment]})).toBe(7);
    expect(run('clean-comment', {comments:[{...liveComment,body:'Later edit'},trustedRequest]})).toBe(7);
    expect(run('clean-comment', {comments:[{...liveComment,body:liveComment.body + '\nUpdated unrelated footer'},trustedRequest]})).toBe(7);
    expect(run('clean-comment', {comments:[{...liveComment,id:7},trustedRequest]})).toBe(7);
    expect(run('clean-comment', {comments:[liveComment,trustedRequest,{...trustedRequest,id:8,created_at:'2026-03-02T10:03:00Z'}]})).toBe(7);
    expect(run('clean-comment', {comments:[liveComment,{...trustedRequest,updated_at:receiptTime}]})).toBe(7);
    expect(run('clean-comment', {comments:[liveComment,trustedRequest,relatedBot]})).toBe(7);
  });
  it('refuses new primary findings, unavailable evidence or absent accepted snapshot', () => {
    expect(run('approval', {inline:[liveInline]})).toBe(7);
    expect(run('clean-comment', {inline:[liveInline]})).toBe(7);
    expect(run('clean-comment', {reviews:[{...liveApproval,state:'CHANGES_REQUESTED'}]})).toBe(7);
    expect(run('clean-comment', {comments:'not valid JSON'})).toBe(7);
    expect(run('approval', {fail:'reviews'})).toBe(7);
    expect(run('approval', {fail:'inline'})).toBe(7);
    expect(run('clean-comment', {fail:'comments'})).toBe(7);
    expect(run('approval', {omitSnapshot:true})).toBe(7);
  });
  it('parses a long ordinary issue discussion from stdin, keeping only relevant current-head evidence', () => {
    const helper = script.match(/^primary_coderabbit_snapshot\(\) \{[\s\S]*?^\}/m)![0];
    const longDiscussion = Array.from({length: 40}, (_, n) =>
      ({...unrelatedBot, id: 100 + n, body: 'Documentation analysis note. '.repeat(180)}));
    const result = spawnSync('bash', ['-c', [
      'set -euo pipefail', helper,
      'coderabbit_marker="<!-- proffera-coderabbit-final-review-request:$head_sha -->"',
      'history="$(cat)"',
      'primary_coderabbit_snapshot clean-comment "[]" "[]" "$history"',
      'primary_coderabbit_snapshot approval "[]" "[]" "$history"',
    ].join('\n')], {encoding:'utf8', env:{...process.env, head_sha:head},
      input:JSON.stringify([...longDiscussion,liveComment,trustedRequest])});
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    const [clean, approval] = result.stdout.trim().split('\n').map(line=>JSON.parse(line));
    expect(clean.comments).toEqual({request:trustedRequest,receipt:liveComment,related:[]});
    expect(approval.comments).toEqual([]);
  });

  it('checks evidence after threads and completes owner authorization last before match-head merge', () => {
    const recheck=script.indexOf('if ! primary_coderabbit_still_valid; then');
    const owner=script.indexOf('final_pr_json="$(gh pr view');
    const admitted=script.indexOf('summary "- Fresh exact-head owner authorization revalidated immediately before merge"');
    const merge=script.indexOf('merge_output="$(gh pr merge');
    expect(recheck).toBeGreaterThan(script.lastIndexOf('if ! review_threads_resolved; then'));
    expect(owner).toBeGreaterThan(recheck);
    expect(admitted).toBeGreaterThan(owner);
    expect(merge).toBeGreaterThan(admitted);
    expect(script.slice(admitted,merge)).not.toMatch(/\bgh\s+(api|pr|issue|workflow)\b/);
  });
});
