/**
 * tests/fit-carry-tier1.test.mjs — rows the gate never judged, and role tier 1
 * rows that never reached Stelios (ticket 201).
 *
 * On 7 December 2026 he found Voy's Founder's Associate - CEO Office himself.
 * The scan had seen it on 7 October, filed it `fit: REVIEW (time budget spent
 * (30 min per run))`, and a ranking ticked it two weeks later. These cases
 * hold the three fixes:
 *
 * - the gate's queue runs carried-over rows first, then role tier 1 titles,
 *   then the rest;
 * - a budget or row-ceiling REVIEW stays open and is rewritten only when a
 *   real verdict lands;
 * - the summary prints `TIER1 OPEN: N` with one line per open role tier 1
 *   PASS or REVIEW row not packed and not in the tracker, and lists any such
 *   row ticked on a ranking, a top-ten cut, a stale cut or the budget.
 *
 * No test here runs `claude` or the network. The end-to-end case is in
 * tests/fit-gate.test.mjs, which owns the fake judge.
 *
 * Run: node test-all.mjs --only fit-carry-tier1
 */

import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  createFitGate,
  isRoleTier1,
  fitQueuePriority,
  collectFitCuts,
  FIT_GATE_CONCURRENCY,
} from '../providers/_fit-gate.mjs';
import {
  extractFitValue,
  collectFitCarryOver,
  applyFitCarryVerdict,
  replacePipelineLines,
  formatFitCarrySummary,
  collectTier1Open,
  collectTier1WronglyClosed,
  formatTier1Summary,
  tier1CloseAllowed,
  collectTrackerDedupIndex,
  buildPostingAgeFilter,
  TIER1_POSTING_AGE_DAYS,
} from '../scan.mjs';
import { pass, fail, rmSync } from './helpers.mjs';

console.log('\nscan.mjs — carried-over fit rows and role tier 1 surfacing (ticket 201)');

const ok = (label, cond) => (cond ? pass(label) : fail(label));
const eq = (label, actual, expected) => (actual === expected
  ? pass(label)
  : fail(`${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`));

const BUDGET = 'REVIEW (time budget spent (30 min per run))';
const ADVERT = 'You will work side by side with our Founder and the CEO Office on the hardest problems.';
const EXCERPT = 'You will work side by side with our Founder and the CEO Office on the hardest problems.';

// ── Role tier 1 by title, or by the gate's reason ────────────────────
{
  for (const title of ["Founder's Associate - CEO Office", 'Founders Associate', 'Founder Associate', 'Founder’s Associate – Italy',
    "Founder's Office Associate", 'Chief of Staff', 'Chief Of Staff - Commercial', 'CEO Office Associate', 'Right-hand to the CEO']) {
    ok(`role tier 1 by title: ${title}`, isRoleTier1(title));
  }
  for (const title of ['Founding Engineer', 'Strategy & Operations Associate', 'Business Operations Manager', 'Staff Engineer', 'Office Manager']) {
    ok(`not role tier 1 by title alone: ${title}`, !isRoleTier1(title));
  }
  ok('a business operations seat the gate calls role tier 1 is role tier 1', isRoleTier1('Business Operations Lead', 'role tier 1: right hand to the founder'));
  ok('and the reason may arrive with its bracket', isRoleTier1('Business Operations Lead', '(role tier 1: right hand to the founder)'));
  ok('role tier 2 in the reason is not role tier 1', !isRoleTier1('Business Operations Lead', 'role tier 2 operations: a bizops seat'));
  eq('queue priority: a carried-over row first', fitQueuePriority({ title: 'Growth Manager', carryOver: true }), 0);
  eq('then a role tier 1 title', fitQueuePriority({ title: "Founder's Associate" }), 1);
  eq('then the rest', fitQueuePriority({ title: 'Growth Manager' }), 2);
}

// ── The gate's queue order ───────────────────────────────────────────
{
  const order = [];
  const holds = [];
  const judge = (prompt) => new Promise((resolve) => {
    const title = (prompt.match(/Title: ([^\n]+)/) || prompt.match(/title[^\n]*?: ([^\n]+)/i) || [])[1] || '?';
    order.push(title.trim());
    holds.push(() => resolve({ text: JSON.stringify({ verdict: 'PASS', reason: 'fine', excerpt: EXCERPT }), models: ['m'] }));
  });
  const gate = createFitGate({
    settings: { enabled: true, skip: true, model: 'm', effort: 'medium', maxRows: 100, budgetMs: 60_000, callTimeoutMs: 5_000, alwaysAllow: [] },
    rules: { brief: 'b', criteria: 'c' },
    judge,
  });
  const row = (title, extra = {}) => ({ company: 'Acme', title, advert: ADVERT, readStatus: 'read', ...extra });
  const pending = [];
  // Fill the limiter, then queue in the worst arrival order.
  for (let i = 0; i < FIT_GATE_CONCURRENCY; i++) pending.push(gate.assess(row(`Busy ${i}`)));
  pending.push(gate.assess(row('Growth Manager A')));
  pending.push(gate.assess(row("Founder's Associate")));
  pending.push(gate.assess(row('Growth Manager B')));
  pending.push(gate.assess(row('Chief of Staff')));
  pending.push(gate.assess(row('Partnerships Manager', { carryOver: true })));
  // Let the queued rows reach the limiter, then release one call at a time.
  await new Promise((r) => setTimeout(r, 10));
  while (order.length < FIT_GATE_CONCURRENCY + 5 || holds.length > 0) {
    const next = holds.shift();
    if (next) next();
    await new Promise((r) => setTimeout(r, 5));
    if (holds.length === 0 && order.length >= FIT_GATE_CONCURRENCY + 5) break;
  }
  await Promise.all(pending);
  const queued = order.slice(FIT_GATE_CONCURRENCY);
  const titleOf = (t) => queued.findIndex((q) => q.includes(t));
  ok('the prompt names the title, so the order can be read', titleOf('Partnerships Manager') !== -1);
  ok('the carried-over row is judged before every new row', titleOf('Partnerships Manager') === 0);
  ok('role tier 1 titles come next, in arrival order', titleOf("Founder's Associate") === 1 && titleOf('Chief of Staff') === 2);
  ok('the rest last, in arrival order', titleOf('Growth Manager A') === 3 && titleOf('Growth Manager B') === 4);
  eq('and every row was judged', gate.tally.pass, FIT_GATE_CONCURRENCY + 5);
}

// ── Which lines are carried over ─────────────────────────────────────
const LINES = {
  budget: `- [ ] https://uk.linkedin.com/jobs/view/4475456516 | Voy | Founder's Associate - CEO Office | London, England, United Kingdom | jd: local:jds/voy-fa.md | route: review | fit: ${BUDGET} | note: local:jds/voy-fa.md`,
  ceiling: '- [ ] https://jobs.example.com/2 | Remote | Chief of Staff - Commercial Strategy | London | jd: local:jds/remote-cos.md | route: review | fit: REVIEW (row ceiling reached (100 per run))',
  noAdvert: `- [ ] https://jobs.example.com/3 | Beta | Growth Manager | London | route: review | fit: ${BUDGET}`,
  ticked: `- [x] https://jobs.example.com/4 | Gamma | Founders Associate | London | jd: local:jds/g.md | route: review | fit: ${BUDGET} | skipped (outside the top ten: a ranking; ranked for Stelios by ticket 41, 2026-12-01)`,
  modelReview: '- [ ] https://jobs.example.com/5 | Delta | Chief of Staff | London | jd: local:jds/d.md | route: review | fit: REVIEW (the rules pull both ways on this seat)',
  failedCall: '- [ ] https://jobs.example.com/6 | Simmer | Chief of Staff | London | jd: local:jds/s.md | route: review | fit: REVIEW (fit call failed: timed out after 180 s)',
  pass: '- [ ] https://jobs.example.com/7 | Sevet | Founder\'s Associate | London | jd: local:jds/sevet.md | route: standard | fit: PASS | note: local:jds/sevet.md',
  packed: '- [ ] https://jobs.example.com/8 | Murphy | Founder\'s Associate | London | jd: local:jds/m.md | route: standard | fit: PASS | packed: 2026-12-09 ticket 200',
  tracked: '- [ ] https://jobs.example.com/9 | Elyos AI | Founders Associate | London | jd: local:jds/e.md | route: standard | fit: PASS',
  skip: '- [ ] https://jobs.example.com/10 | Spruce | Founder\'s Associate – Italy | London | route: review | fit: SKIP (requires Italian at C2)',
  plain: '- [ ] https://jobs.example.com/11 | Nous | Growth Manager | London | route: standard | fit: PASS',
  tier1Reason: '- [ ] https://jobs.example.com/12 | NODI | Founding Operator (Business Operations Lead) | London | route: standard | fit: PASS (role tier 1: right hand to the two founders)',
  closedLive: '- [x] https://jobs.example.com/13 | Improbable | Founders Associate - Bolter | London | route: standard | fit: PASS | skipped (closed: checked live 11 October 2026 by ticket 27; ticked for Stelios, 2026-12-01)',
  oldRanking: '- [x] https://jobs.example.com/14 | Foundational | Founders Associate | London | route: standard | fit: PASS | skipped (outside the top ten: on-site; ranked for Stelios by ticket 41, 2026-10-20)',
};
const queueText = `# Pipeline\n\n## Pending\n\n${Object.values(LINES).join('\n')}\n\n## Processed\n`;

{
  eq('the fit value is read with its nested brackets', extractFitValue(LINES.budget), BUDGET);
  eq('and a bare PASS', extractFitValue(LINES.pass), 'PASS');
  const carry = collectFitCarryOver(queueText);
  const companies = carry.map((c) => c.company);
  eq('three open rows are carried: the budget, the ceiling, and the one with no advert', companies.join(','), 'Voy,Remote,Beta');
  ok('a ticked row, a model REVIEW and a failed call are not carried', !companies.includes('Gamma') && !companies.includes('Delta') && !companies.includes('Simmer'));
  const voy = carry[0];
  ok('the carried job reads its stored advert and is marked carryOver',
    voy.job.jdPath === 'jds/voy-fa.md' && voy.job.readStatus === null && voy.job.carryOver === true && voy.title === "Founder's Associate - CEO Office");
  ok('a carried row with no advert goes to the gate as unread', carry[2].job.readStatus === 'unread');
  eq('the line number is kept for the summary', voy.lineNumber, 5);
}

// ── What a carried row becomes ───────────────────────────────────────
{
  const [voy] = collectFitCarryOver(queueText);
  const waiting = applyFitCarryVerdict(voy, { verdict: 'REVIEW', reason: 'time budget spent (30 min per run)', ceiling: true });
  ok('the budget again: the line is left exactly as it was, still open', waiting.kind === 'waiting' && waiting.line === voy.line);

  const passed = applyFitCarryVerdict(voy, { verdict: 'PASS', reason: 'role tier 1: founder seat', held: false }, { routing: { route: 'standard', bucket: 'untiered' } });
  eq('a PASS gets its verdict and the route a new PASS row would get', passed.line,
    "- [ ] https://uk.linkedin.com/jobs/view/4475456516 | Voy | Founder's Associate - CEO Office | London, England, United Kingdom | jd: local:jds/voy-fa.md | route: standard | fit: PASS (role tier 1: founder seat) | note: local:jds/voy-fa.md");

  const review = applyFitCarryVerdict(voy, { verdict: 'REVIEW', reason: 'the rules pull both ways', held: false }, { routing: { route: 'score', bucket: 'tier1' } });
  ok('a real REVIEW stays held as review', /\| route: review \| fit: REVIEW \(the rules pull both ways\) \| note:/.test(review.line) && review.line.startsWith('- [ ]'));

  const held = applyFitCarryVerdict(voy, { verdict: 'SKIP', reason: 'needs a banking pedigree', held: true }, { routing: { route: 'standard' } });
  ok('a SKIP kept in the Inbox stays open, routed review', held.kind === 'SKIP' && held.line.startsWith('- [ ]') && /route: review \| fit: SKIP \(needs a banking pedigree\)/.test(held.line));

  const cut = applyFitCarryVerdict(voy, { verdict: 'SKIP', reason: 'needs a banking pedigree', held: false }, { date: '2026-12-08' });
  ok('a SKIP that leaves the Inbox is ticked in place with the gate\'s tail',
    cut.kind === 'skipped' && cut.line.startsWith('- [x] ') && cut.line.endsWith('| skipped (fit: needs a banking pedigree, 2026-12-08)'));
  const cuts = collectFitCuts(cut.line, { today: '2026-12-08' });
  ok('and the repeat check reads that tick as the gate\'s own cut', cuts.size === 1);

  const summary = formatFitCarrySummary([
    { kind: 'PASS', company: 'Voy', title: "Founder's Associate - CEO Office", lineNumber: 509 },
    { kind: 'waiting', company: 'Beta', title: 'Growth Manager', lineNumber: 7 },
    { kind: 'skipped', company: 'Gamma', title: 'Ops', lineNumber: 9 },
  ]);
  ok('the carry-over summary counts each outcome', summary[0].includes('3 rows left on an earlier run') && summary[0].includes('PASS 1, SKIP 1 (ticked 1), REVIEW 0, still waiting 1'));
  ok('and names each row with its line', summary.includes("FIT CARRY | Voy | Founder's Associate - CEO Office | line 509 | PASS")
    && summary.includes('FIT CARRY | Beta | Growth Manager | line 7 | still waiting on the budget'));
  eq('nothing carried, nothing printed', formatFitCarrySummary([]).length, 0);
}

// ── Lines are replaced under the lock, never guessed ────────────────
{
  const dir = mkdtempSync(join(tmpdir(), 'co-t201-'));
  try {
    const file = join(dir, 'pipeline.md');
    writeFileSync(file, queueText);
    const result = await replacePipelineLines([
      { from: LINES.budget, to: LINES.budget.replace(BUDGET, 'PASS') },
      { from: 'a line somebody already changed', to: 'x' },
      { from: LINES.plain, to: LINES.plain },
    ], { pipelinePath: file });
    const after = readFileSync(file, 'utf-8');
    ok('the found line is replaced', after.includes(LINES.budget.replace(BUDGET, 'PASS')) && !after.includes(LINES.budget));
    ok('a line that changed meanwhile is reported, not written', result.changed === 1 && result.missing.length === 1);
    eq('nothing else moves', after.split('\n').length, queueText.split('\n').length);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── TIER1 OPEN ───────────────────────────────────────────────────────
{
  const tracker = '# Applications Tracker\n\n| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|-----|------|-------|--------|-----|--------|-------|\n| 354 | 2026-10-11 | Elyos AI | — | Founders Associate | 3.2/5 | Evaluated | ❌ | — | 996 hours |\n';
  const trackerIndex = collectTrackerDedupIndex({ applicationsText: tracker, trackerPath: '/nonexistent/applications.md' });
  const open = collectTier1Open(queueText, { trackerIndex });
  const names = open.map((r) => r.company);
  eq('open role tier 1 PASS and REVIEW rows are listed', names.join(','), 'Voy,Remote,Delta,Simmer,Sevet,NODI');
  ok('a packed row, a tracker row, a SKIP, a ticked row and a role tier 2 row are not',
    !names.includes('Murphy') && !names.includes('Elyos AI') && !names.includes('Spruce') && !names.includes('Gamma') && !names.includes('Nous'));
  const lines = formatTier1Summary(open, []);
  ok('the summary opens with the count', lines[0].startsWith('TIER1 OPEN: 6'));
  ok('and one line per row with its line number, fit and link',
    lines.includes(`TIER1 | line 5 | Voy | Founder's Associate - CEO Office | fit: ${BUDGET} | https://uk.linkedin.com/jobs/view/4475456516`));
  eq('none open still prints the count', formatTier1Summary([], [])[0].startsWith('TIER1 OPEN: 0'), true);
}

// ── Wrongly closed ───────────────────────────────────────────────────
{
  ok('a ranking may not close a role tier 1 row', !tier1CloseAllowed('outside the top ten: x; ranked for Stelios by ticket 41, 2026-10-20'));
  ok('nor a stale cut, nor the budget', !tier1CloseAllowed('stale: first seen 2026-08-28') && !tier1CloseAllowed('time budget spent (30 min per run)'));
  ok('a live check, his word or a tracker row may', tier1CloseAllowed('closed: checked live 11 October 2026') && tier1CloseAllowed('no to the chief of staff seats, Stelios, 2026-11-23') && tier1CloseAllowed('duplicate: tracker row 327'));
  const wrong = collectTier1WronglyClosed(queueText, { today: '2026-12-07' });
  eq('a recent ranking tick is listed; a live-check tick and one older than 30 days are not', wrong.map((r) => r.company).join(','), 'Gamma');
  const lines = formatTier1Summary([], wrong);
  ok('and printed under its own count', lines.includes('TIER1 CLOSED WRONGLY: 1   (ticked on a ranking, a top-ten cut, a stale cut or the budget; reopen unless the advert is closed)')
    && lines.some((l) => l.startsWith('TIER1 CLOSED | line 8 | Gamma | Founders Associate | outside the top ten')));
}

// ── The posting-age cut spares a live role tier 1 seat ───────────────
{
  const DAY = 86_400_000;
  const NOW = Date.parse('2026-12-07T09:00:00Z');
  const murphy = Date.parse('2026-08-09T07:43:06Z'); // Murphy's London Founder's Associate, still open 7 Dec
  const age = buildPostingAgeFilter(21, NOW);
  ok('Murphy\'s Founder\'s Associate, 120 days old, passes the age cut', age(murphy, "Founder's Associate"));
  ok('a chief of staff seat 170 days old passes', age(NOW - 170 * DAY, 'Chief of Staff'));
  ok('a role tier 1 seat past the tier 1 limit is still cut', !age(NOW - (TIER1_POSTING_AGE_DAYS + 5) * DAY, "Founder's Associate"));
  ok('any other title 120 days old is cut as before', !age(murphy, 'Growth Manager'));
  ok('a call with no title behaves as before', !age(murphy) && age(NOW - 10 * DAY));
  ok('the tier 1 limit comes from the config when set', !buildPostingAgeFilter(21, NOW, { tier1MaxAgeDays: 90 })(murphy, "Founder's Associate"));
  ok('and is never shorter than the general limit', buildPostingAgeFilter(150, NOW, { tier1MaxAgeDays: 30 })(murphy, "Founder's Associate"));
  ok('with no general limit nothing is cut', buildPostingAgeFilter(undefined, NOW)(NOW - 9999 * DAY, 'Growth Manager'));
}
