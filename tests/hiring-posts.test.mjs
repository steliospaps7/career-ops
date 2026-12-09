/**
 * tests/hiring-posts.test.mjs — LinkedIn hiring posts and list accounts (ticket 196b).
 *
 * Every ScrapeCreators answer here is a fixture saved from a real reply of
 * 7 December 2026 (tests/fixtures/scrapecreators/, trimmed to the fields the
 * code reads). No test calls the network or holds a real key: the client takes
 * an injected fetch, and the end-to-end case runs scan.mjs with the key unset.
 *
 * When HIRING_POSTS_TEST_BOARD is set, this file prints that board and does
 * nothing else (local-parser runs in-repo scripts only).
 *
 * Run: node test-all.mjs --only hiring-posts
 */

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';

if (process.env.HIRING_POSTS_TEST_BOARD) {
  console.log(process.env.HIRING_POSTS_TEST_BOARD);
} else {
  await suite();
}

async function suite() {
  console.log('\nhiring-posts.mjs — LinkedIn hiring posts and list accounts (ticket 196b)');
  const {
    ukDate, ukWeekday, weekStart, loadHiringPostsConfig, readLedger, planHiringPosts, runHiringPosts,
    findRole, findCompany, postToJob, listCompanies, postIsByAccount, pickAccounts, readState,
  } = await import('../hiring-posts.mjs');
  const { searchPostsUrl, searchLinkedInPosts, postText } = await import('../plugins/scrapecreators/_sc.mjs');
  const { matchedTitleKeywords } = await import('../scan.mjs');
  const { validateManifest } = await import('../plugins/_engine.mjs');

  const ok = (label, cond) => (cond ? pass(label) : fail(label));
  const eq = (label, actual, expected) => (JSON.stringify(actual) === JSON.stringify(expected)
    ? pass(label)
    : fail(`${label} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`));

  const dirs = [];
  const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'co-hiring-posts-'));
    dirs.push(d);
    return d;
  };
  const FIX = join(ROOT, 'tests', 'fixtures', 'scrapecreators');
  const fixture = (name) => JSON.parse(readFileSync(join(FIX, name), 'utf-8'));
  const COS = fixture('hiring-posts-chief-of-staff-london.json');
  const FA = fixture('hiring-posts-founders-associate-uk.json');
  const GRACE = fixture('list-account-grace-gong.json');
  const TITLE_FILTER = { positive: ['Chief of Staff', "Founder's Associate", 'Founders Associate', 'BizOps', 'Business Operations', 'Creative Strategist', 'Growth Marketing'] };
  const matchTitle = (text) => matchedTitleKeywords(text, TITLE_FILTER);
  const KEY = 'test-key-never-real-0000';

  /** A fake fetch: answers from `byQuery` (query text → fixture), records calls. */
  function fakeFetch(byQuery, fallback = { posts: [] }) {
    const calls = [];
    const fn = async (url, init) => {
      const u = new URL(url);
      calls.push({ host: u.host, path: u.pathname, query: u.searchParams.get('query'), date: u.searchParams.get('date_posted'), key: init?.headers?.['x-api-key'], url });
      const body = byQuery[u.searchParams.get('query')] || fallback;
      return { ok: true, status: 200, text: async () => JSON.stringify({ credits_charged: 1, credits_remaining: 5000 - calls.length, ...body }) };
    };
    fn.calls = calls;
    return fn;
  }

  try {
    // ── The plugin ─────────────────────────────────────────────────────
    {
      const manifest = JSON.parse(readFileSync(join(ROOT, 'plugins', 'scrapecreators', 'manifest.json'), 'utf-8'));
      const v = validateManifest(manifest, join(ROOT, 'plugins', 'scrapecreators'), 'scrapecreators');
      ok('the manifest validates like the apify one', v && v.id === 'scrapecreators');
      eq('it needs SCRAPECREATORS_API_KEY', manifest.requiredEnv, ['SCRAPECREATORS_API_KEY']);
      eq('and may reach api.scrapecreators.com only', manifest.allowedHosts, ['api.scrapecreators.com']);
      const url = searchPostsUrl("hiring founder's associate London");
      ok('the search goes to the post-search endpoint', url.startsWith('https://api.scrapecreators.com/v1/linkedin/search/posts?'));
      ok('for the last week by default', new URL(url).searchParams.get('date_posted') === 'last-week');
      const f = fakeFetch({ 'hiring chief of staff London': COS });
      const r = await searchLinkedInPosts('hiring chief of staff London', { key: KEY, fetchImpl: f });
      eq('the key rides in the x-api-key header', f.calls[0].key, KEY);
      ok('and never in the URL', !f.calls[0].url.includes(KEY));
      eq('the posts come back', r.posts.length, COS.posts.length);
      eq('with the credits the reply states', [r.creditsCharged, Number.isFinite(r.creditsRemaining)], [1, true]);
      const bad = async () => ({ ok: false, status: 401, text: async () => '{"error":"bad key"}' });
      let msg = '';
      try { await searchLinkedInPosts('x', { key: KEY, fetchImpl: bad }); } catch (e) { msg = e.message; }
      ok('a refused call names the status', msg.includes('HTTP 401'));
      ok('and never the key', !msg.includes(KEY));
      let noKey = '';
      try { await searchLinkedInPosts('x', { key: '', fetchImpl: bad }); } catch (e) { noKey = e.message; }
      ok('no key, no call', noKey.includes('SCRAPECREATORS_API_KEY missing'));
    }

    // ── Reading posts (real replies) ───────────────────────────────────
    {
      const byAuthor = (fx, name) => fx.posts.find(p => p.author.name === name);
      const aldelia = postToJob(byAuthor(COS, 'Aldelia'), matchTitle);
      eq('a company page names itself', [aldelia.job?.company, aldelia.job?.title], ['Aldelia', 'Chief of Staff']);
      const ops = postToJob(byAuthor(COS, 'Scott Amenta'), matchTitle);
      eq('a founder post: the company it names and the role nearest "hiring"', [ops.job?.company, ops.job?.title], ['Operators', 'BizOps Lead']);
      eq('the post is the row link', ops.job?.url, byAuthor(COS, 'Scott Amenta').url);
      eq('London in the text is the location', ops.job?.location, 'London, United Kingdom');
      ok('the post text is the advert', ops.job?.description.includes('3+ years in operations'));
      ok('the post date is the posting date', ops.job?.postedAt === Date.parse('2026-12-02T14:41:32.514Z'));
      eq('a recruiter post for an unnamed client is dropped: no company', postToJob(byAuthor(COS, 'Richard Rosser'), matchTitle).drop, 'no company');
      eq('a post with no title positive is dropped', postToJob(byAuthor(COS, 'Love Success'), matchTitle).drop, 'no title');
      eq('"founded Fuse Energy" names the company', postToJob(byAuthor(COS, 'Max Pavier'), matchTitle).job?.company, 'Fuse Energy');
      eq('"at Jumpstart:" names the company, "at 6pm" does not', postToJob(byAuthor(COS, 'Lily Hammond'), matchTitle).job?.company, 'Jumpstart');
      eq("Founders' Associate reads in the post's spelling", findRole("Rachel and I are hiring a Founders' Associate to work with us at Zinc Innovation Partners", matchTitle), "Founders' Associate");
      eq('and the company after "at"', findCompany({ author: { url: 'https://uk.linkedin.com/in/x' } }, 'We are hiring a Founders’ Associate to work with us at Zinc Innovation Partners, our agency.'), 'Zinc Innovation Partners');
      const fm = postToJob(FA.posts[0], matchTitle);
      eq('a company page hiring a Founder\'s Associate', [fm.job?.company, fm.job?.title], ['foundermatcha', "Founder's Associate"]);
    }

    // ── List posts (real replies) ──────────────────────────────────────
    {
      const europe = GRACE.posts.find(p => p.url.includes('europe-ai-startups'));
      const names = listCompanies(postText(europe));
      eq('Grace Gong\'s Europe edition: every company line', names.length, 34);
      eq('in order, from the first', names.slice(0, 3), ['Lexroom', 'Conduct', 'THEKER Robotics']);
      ok('and not her header, intro or sign-off', !names.some(n => /HIRING|Here are|Career page|follow me|Special thanks/i.test(n)));
      eq('a flag and a place in brackets (HatchWork\'s shape)', listCompanies('🇬🇧 Condukt (London) 👤 Paulo G.: real-time business checks\n🇬🇧 Spruce (London) 👤 Joseph Saxby: software'), ['Condukt', 'Spruce']);
      eq('numbered lines (funding roundups)', listCompanies('1. Outset · AI that interviews your customers\n2. Reonic · AI agents for installers'), ['Outset', 'Reonic']);
      eq('a "Company:" label (Laura\'s List)', listCompanies('❤️ Chief of Staff\nCompany: Reach AI\nSalary: $140,000'), ['Reach AI']);
      ok('a post is matched to its account by address', postIsByAccount(europe, 'gracegong') && !postIsByAccount(europe, 'grace'));
    }

    // ── The UK day ─────────────────────────────────────────────────────
    {
      eq('08:58 and 09:00 UK are the same UK day', [ukDate(new Date('2026-12-08T08:58:00Z')), ukDate(new Date('2026-12-08T09:00:00Z'))], ['2026-12-08', '2026-12-08']);
      eq('in summer time 00:30 UK is already the next day', ukDate(new Date('2026-07-01T23:30:00Z')), '2026-07-02');
      eq('7 December 2026 is a Monday', ukWeekday(new Date('2026-12-07T09:00:00Z')), 'Mon');
      eq('its week starts that day', weekStart('2026-12-10'), '2026-12-07');
    }

    const cfg = loadHiringPostsConfig(join(ROOT, 'config', 'hiring-posts.yml'));
    // ── The config file ────────────────────────────────────────────────
    {
      eq('six daily phrasings, each with a place', cfg.daily.queries.length, 6);
      ok('every phrasing names London or UK', cfg.daily.queries.every(q => /London|UK/.test(q)));
      eq('six calls a day at most', cfg.daily.maxCalls, 6);
      eq('the config\'s 23 calls a week stand, not clipped to 10 (tickets 201, 244)', cfg.weekly.maxCalls, 23);
      const weeklyFrom = (line) => {
        const d = mkdtempSync(join(tmpdir(), 'co-hp-cap-'));
        const f = join(d, 'hiring-posts.yml');
        writeFileSync(f, `daily:\n  queries: ["hiring London"]\nweekly:\n${line}  accounts: []\n`);
        const max = loadHiringPostsConfig(f).weekly.maxCalls;
        rmSync(d, { recursive: true, force: true });
        return max;
      };
      eq('weekly max_calls above the ceiling is held at 25', weeklyFrom('  max_calls: 40\n'), 25);
      eq('weekly max_calls unset means 10', weeklyFrom(''), 10);
      eq('weekly max_calls 0 switches the weekly calls off', weeklyFrom('  max_calls: 0\n'), 0);
      // The list grows by ticket (36 after PR #43), so the test reads it rather than pinning a count.
      ok('Grace Gong first, and at least 15 more accounts', cfg.weekly.accounts[0].profile === 'gracegong' && cfg.weekly.accounts.length >= 16);
      eq('no account is listed twice', new Set(cfg.weekly.accounts.map(a => a.profile)).size, cfg.weekly.accounts.length);
      ok('each account says why', cfg.weekly.accounts.every(a => typeof a.why === 'string' && a.why.length > 10));
    }

    // ── No key: one WARNING, nothing else ──────────────────────────────
    {
      const dir = tempDir();
      const ledger = join(dir, 'ledger.tsv');
      const p = planHiringPosts({ cfg, key: undefined, ledgerPath: ledger, now: new Date('2026-12-08T09:00:00Z') });
      eq('no key: the source does not run', p.run, false);
      eq('and says so in one WARNING line', p.lines.filter(l => l.startsWith('WARNING: SCRAPECREATORS_API_KEY missing')).length, 1);
      ok('no ledger line is written, so the key works the same day once added', !existsSync(ledger));
      eq('a dry run spends nothing', planHiringPosts({ cfg, key: KEY, ledgerPath: ledger, dryRun: true }).run, false);
    }

    // ── A weekday: six calls, first run only ───────────────────────────
    {
      const dir = tempDir();
      const ledgerPath = join(dir, 'data', 'hiring-posts-ledger.tsv');
      const statePath = join(dir, 'data', 'list-accounts-state.json');
      const tuesday = new Date('2026-12-08T08:58:00Z');
      const plan = planHiringPosts({ cfg, key: KEY, ledgerPath, now: tuesday });
      eq('the 08:58 catch-up run is the day\'s first run', plan.run, true);
      eq('it plans the six phrasings', plan.plan.daily.length, 6);
      eq('and no list accounts on a Tuesday', plan.plan.monday, false);
      const fetch = fakeFetch({ 'hiring chief of staff London': COS, "hiring founder's associate London": FA, "hiring founder's associate remote UK": COS });
      const saved = [];
      const out = await runHiringPosts({
        cfg, key: KEY, plan: plan.plan, ledgerPath, statePath, matchTitle,
        isKnownCompany: () => false, saveAdvert: (r) => { saved.push(r); return { path: `jds/${saved.length}.md` }; }, fetchImpl: fetch,
      });
      eq('six calls, no more', fetch.calls.length, 6);
      ok('all to api.scrapecreators.com, last week', fetch.calls.every(c => c.host === 'api.scrapecreators.com' && c.date === 'last-week'));
      const companies = out.jobs.map(j => j.company).sort();
      eq('rows only where a title positive and a company meet', companies, ['Aldelia', 'Formation Advisory', 'Fuse Energy', 'Jumpstart', 'Operators', 'foundermatcha']);
      eq('a post seen by two phrasings is one row', out.jobs.length, new Set(out.jobs.map(j => j.url)).size);
      eq('every row\'s post text is saved as its advert', saved.length, out.jobs.length);
      ok('as a read advert', saved.every(r => r.status === 'read' && r.text.length > 0));
      ok('the row says whose post it is', out.jobs.every(j => /^LinkedIn post by /.test(j.note)));
      ok('the summary counts the drops', out.lines.some(l => /dropped \d+ no title positive, 1 no company named, \d+ repeats/.test(l)));
      ok('and logs calls and credits', out.lines.some(l => /ScrapeCreators:\s+6 call\(s\), 6 credit\(s\) charged/.test(l)));
      const rows = readLedger(ledgerPath);
      eq('one ledger line for the UK day', [...rows.keys()], ['2026-12-08']);
      eq('with its counts', [rows.get('2026-12-08').daily, rows.get('2026-12-08').weekly, rows.get('2026-12-08').charged], [6, 0, '6']);
      const again = planHiringPosts({ cfg, key: KEY, ledgerPath, now: new Date('2026-12-08T09:00:00Z') });
      eq('the 09:00 run after it spends nothing', again.run, false);
      ok('and says why', again.lines[0].includes('already read today'));
      eq('the 17:00 run spends nothing', planHiringPosts({ cfg, key: KEY, ledgerPath, now: new Date('2026-12-08T17:00:00Z') }).run, false);
      eq('the next UK day runs again', planHiringPosts({ cfg, key: KEY, ledgerPath, now: new Date('2026-12-09T09:00:00Z') }).run, true);
    }

    // ── Monday: list accounts ──────────────────────────────────────────
    {
      const dir = tempDir();
      const ledgerPath = join(dir, 'hiring-posts-ledger.tsv');
      const statePath = join(dir, 'list-accounts-state.json');
      const graceOnly = { ...cfg, daily: { ...cfg.daily, queries: [] } };
      const known = new Set(['elevenlabs', 'fractile', 'metaview', 'lovable']);
      const run = async (iso, fetch) => {
        const plan = planHiringPosts({ cfg: graceOnly, key: KEY, ledgerPath, now: new Date(iso) });
        if (!plan.run) return { plan };
        const out = await runHiringPosts({ cfg: graceOnly, key: KEY, plan: plan.plan, ledgerPath, statePath, matchTitle, isKnownCompany: (n) => known.has(n.toLowerCase()), fetchImpl: fetch });
        return { plan, out };
      };
      const f1 = fakeFetch({ [cfg.weekly.accounts[0].query]: GRACE });
      const { out } = await run('2026-12-07T09:00:00Z', f1);
      eq('the config\'s weekly calls on a Monday', f1.calls.length, cfg.weekly.maxCalls);
      eq('Grace Gong first', f1.calls[0].query, cfg.weekly.accounts[0].query);
      const news = out.lines.filter(l => l.startsWith('NEW COMPANY | '));
      ok('a company portals.yml does not track is a NEW COMPANY line', news.some(l => l.startsWith('NEW COMPANY | Nscale | Grace Gong | https://www.linkedin.com/posts/gracegong_')));
      ok('a tracked one is not', !news.some(l => / \| (ElevenLabs|Fractile|Metaview|Lovable) \| /.test(l)));
      eq('each company once, across both of her lists', news.length, new Set(news.map(l => l.split(' | ')[1])).size);
      eq('nothing goes into the pipeline', out.jobs.length, 0);
      ok('the summary counts the Monday', out.lines.some(l => new RegExp(`List accounts:\\s+${cfg.weekly.maxCalls} search\\(es\\)`).test(l)));
      const f2 = fakeFetch({});
      eq('a second run that Monday spends nothing', (await run('2026-12-07T17:00:00Z', f2)).plan.run, false);
      // Next Monday: the six unsearched accounts go first, then the oldest.
      const f3 = fakeFetch({ [cfg.weekly.accounts[0].query]: GRACE });
      const week2 = await run('2026-12-14T09:00:00Z', f3);
      eq('the accounts take turns: the unsearched ones first', f3.calls[0].query, cfg.weekly.accounts[cfg.weekly.maxCalls].query);
      eq('a company already reported is not reported again', week2.out.lines.filter(l => l.startsWith('NEW COMPANY')).length, 0);
      // drop_after_days with nothing new: the account is dropped at its first
      // search on or after that day. The window and the turn length come from
      // config/hiring-posts.yml (56 days and 18 a week since PR #43), so the
      // Mondays are walked until it happens rather than pinned to one date.
      const state = readState(statePath);
      const second = cfg.weekly.accounts[1].profile;
      ok('an account searched with nothing new has no new-company date', state.accounts[second] && !state.accounts[second].lastNewCompany);
      const ageOn = (iso) => Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse('2026-12-07T12:00:00Z')) / 86_400_000);
      const drops = new Map();
      for (let week = 2; week <= 30 && !drops.has(second); week++) {
        const monday = new Date(Date.parse('2026-12-07T09:00:00Z') + week * 7 * 86_400_000).toISOString().slice(0, 10);
        const out = (await run(`${monday}T09:00:00Z`, fakeFetch({}))).out;
        for (const l of out?.lines || []) {
          const m = l.match(/^DROPPED ACCOUNT \| (.+?) \| no new company since (\d{4}-\d{2}-\d{2})$/);
          if (m) {
            const acc = cfg.weekly.accounts.find(a => a.name === m[1]);
            if (acc && !drops.has(acc.profile)) drops.set(acc.profile, { on: monday, since: m[2] });
          }
        }
      }
      const dropSecond = drops.get(second);
      ok(`after ${cfg.weekly.dropAfterDays} days with no new company it is dropped`, dropSecond && dropSecond.since === '2026-12-07' && ageOn(dropSecond.on) >= cfg.weekly.dropAfterDays);
      ok('at its first search on or after that day, not weeks later', dropSecond && ageOn(dropSecond.on) < cfg.weekly.dropAfterDays + 7 * Math.ceil(cfg.weekly.accounts.length / Math.max(1, cfg.weekly.maxCalls)));
      eq('and is not searched again', pickAccounts(cfg.weekly.accounts, readState(statePath), cfg.weekly.accounts.length).some(a => a.profile === second), false);
      const graceDrop = drops.get('gracegong');
      ok(`Grace Gong, who named new companies on 7 December, is kept for at least ${cfg.weekly.dropAfterDays} days`, !graceDrop || ageOn(graceDrop.on) >= cfg.weekly.dropAfterDays);
    }

    // ── End to end: the scan with no key ───────────────────────────────
    {
      const dir = tempDir();
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
      writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');
      const portals = join(dir, 'portals.yml');
      writeFileSync(portals, 'title_filter:\n  positive:\n    - "Manager"\ntracked_companies:\n  - name: Test Board\n    careers_url: https://boards.example.com/hp\n    parser:\n      command: node\n      script: tests/hiring-posts.test.mjs\n');
      const profile = join(dir, 'profile.yml');
      writeFileSync(profile, 'candidate:\n  full_name: Test\n');
      const env = { ...process.env };
      for (const name of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_SCAN_SOURCES', 'CAREER_OPS_TRACKER', 'CAREER_OPS_TIERS', 'SCRAPECREATORS_API_KEY']) delete env[name];
      Object.assign(env, {
        CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals, CAREER_OPS_PROFILE: profile,
        CAREER_OPS_TIERS: join(dir, 'data', 'no-tiers.tsv'),
        HIRING_POSTS_TEST_BOARD: JSON.stringify([{ title: 'Ops Manager', company: 'Board Co', url: 'https://boards.example.com/hp/1', location: 'London' }]),
      });
      const stdout = execFileSync(NODE, [join(ROOT, 'scan.mjs')], { cwd: dir, env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
      eq('the run summary carries one WARNING for the missing key', stdout.split('\n').filter(l => l.startsWith('WARNING: SCRAPECREATORS_API_KEY missing')).length, 1);
      ok('the hiring-post source is not read', !/Hiring posts:|ScrapeCreators:/.test(stdout));
      ok('no ledger line', !existsSync(join(dir, 'data', 'hiring-posts-ledger.tsv')));
      ok('the rest of the scan runs as before', /New offers added:\s+1/.test(stdout));
    }

    // ── Review fixes (PR #42) ──────────────────────────────────────────
    /** A scan lane: temp data root, a one-row local board, a portals file. */
    const lane = (positives = ['Manager']) => {
      const dir = tempDir();
      mkdirSync(join(dir, 'data'), { recursive: true });
      writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
      writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|------|---------|------|-------|--------|-----|--------|-------|\n');
      const portals = join(dir, 'portals.yml');
      writeFileSync(portals, `title_filter:\n  positive:\n${positives.map(p => `    - "${p}"\n`).join('')}tracked_companies:\n  - name: Test Board\n    careers_url: https://boards.example.com/hp\n    parser:\n      command: node\n      script: tests/hiring-posts.test.mjs\n`);
      const profile = join(dir, 'profile.yml');
      writeFileSync(profile, 'candidate:\n  full_name: Test\n');
      return { dir, portals, profile };
    };
    const scanEnv = (l, extra = {}) => {
      const env = { ...process.env };
      for (const name of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_SCAN_SOURCES', 'CAREER_OPS_TRACKER', 'CAREER_OPS_TIERS', 'SCRAPECREATORS_API_KEY', 'CAREER_OPS_HIRING_POSTS_CONFIG']) delete env[name];
      return Object.assign(env, {
        CAREER_OPS_ROOT: l.dir, CAREER_OPS_PORTALS: l.portals, CAREER_OPS_PROFILE: l.profile,
        CAREER_OPS_TIERS: join(l.dir, 'data', 'no-tiers.tsv'),
        HIRING_POSTS_TEST_BOARD: JSON.stringify([{ title: 'Ops Manager', company: 'Board Co', url: 'https://boards.example.com/hp/1', location: 'London' }]),
      }, extra);
    };

    // Fix 1: a broken settings file costs the source, not the scan.
    {
      const l = lane();
      const badCfg = join(l.dir, 'hiring-posts.yml');
      writeFileSync(badCfg, 'daily:\n  queries: [\n    - "unclosed\n');
      const stdout = execFileSync(NODE, [join(ROOT, 'scan.mjs')], { cwd: l.dir, env: scanEnv(l, { CAREER_OPS_HIRING_POSTS_CONFIG: badCfg }), encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
      eq('a typo in hiring-posts.yml prints one WARNING', stdout.split('\n').filter(x => x.startsWith('WARNING: hiring-posts.yml unreadable')).length, 1);
      ok('and the scan carries on', /New offers added:\s+1/.test(stdout));
    }

    // Fix 2: every daily call threw and nothing was charged: the day is given back.
    {
      const dir = tempDir();
      const ledgerPath = join(dir, 'hiring-posts-ledger.tsv');
      const statePath = join(dir, 'list-accounts-state.json');
      const plan = planHiringPosts({ cfg, key: KEY, ledgerPath, now: new Date('2026-12-08T08:58:00Z') });
      const down = async () => { throw new Error('getaddrinfo ENOTFOUND api.scrapecreators.com'); };
      const out = await runHiringPosts({ cfg, key: KEY, plan: plan.plan, ledgerPath, statePath, matchTitle, isKnownCompany: () => false, fetchImpl: down });
      eq('six calls tried', out.lines.filter(x => x.startsWith('WARNING: hiring-post search failed')).length, 6);
      ok('the UK day is not on the ledger', !readLedger(ledgerPath).has('2026-12-08'));
      ok('the summary says the next run retries', out.lines.some(x => x.includes('left open, the next run retries')));
      eq('so the 17:00 run tries again', planHiringPosts({ cfg, key: KEY, ledgerPath, now: new Date('2026-12-08T17:00:00Z') }).run, true);
      // One call that worked keeps the day spent.
      let n = 0;
      const flaky = async (url, init) => (n++ === 0 ? fakeFetch({}, COS)(url, init) : down());
      const plan2 = planHiringPosts({ cfg, key: KEY, ledgerPath, now: new Date('2026-12-08T17:00:00Z') });
      await runHiringPosts({ cfg, key: KEY, plan: plan2.plan, ledgerPath, statePath, matchTitle, isKnownCompany: () => false, fetchImpl: flaky });
      ok('one charged call keeps the day spent', readLedger(ledgerPath).has('2026-12-08'));
    }

    // Fix 3: a place name ends the title.
    {
      eq('"Chief of Staff London" is a Chief of Staff', findRole("We're hiring a Chief of Staff London based, to work with our CEO", matchTitle), 'Chief of Staff');
      eq('"BizOps Lead" keeps its Lead', findRole("we're hiring a BizOps Lead Remote UK", matchTitle), 'BizOps Lead');
    }

    // Fix 4: a `|` never reaches a NEW COMPANY line.
    {
      eq('"Company: X | Y" gives X', listCompanies('Company: Reach AI | New York\nSalary: $140,000'), ['Reach AI']);
      ok('no listed name carries a |', !listCompanies('Acme | Ltd - builds things\nCompany: Foo|Bar').some(n => n.includes('|')));
    }

    // Item 5: the scan with a key and a fake ScrapeCreators, end to end.
    {
      const l = lane(['Chief of Staff', 'BizOps']);
      const cfgPath = join(l.dir, 'hiring-posts.yml');
      writeFileSync(cfgPath, 'daily:\n  queries:\n    - "hiring chief of staff London"\nweekly:\n  accounts: []\n');
      const calls = join(l.dir, 'sc-calls.txt');
      const preload = new URL(`file://${join(ROOT, 'tests', 'fixtures', 'scrapecreators', 'fake-fetch.mjs')}`).href;
      const stdout = execFileSync(NODE, ['--import', preload, join(ROOT, 'scan.mjs')], {
        cwd: l.dir,
        env: scanEnv(l, { CAREER_OPS_HIRING_POSTS_CONFIG: cfgPath, SCRAPECREATORS_API_KEY: KEY, SC_FAKE_FIXTURE: join(FIX, 'hiring-posts-chief-of-staff-london.json'), SC_FAKE_CALLS: calls }),
        encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      eq('one ScrapeCreators call', readFileSync(calls, 'utf-8').trim().split('\n'), ['hiring chief of staff London']);
      const pipeline = readFileSync(join(l.dir, 'data', 'pipeline.md'), 'utf-8');
      const row = pipeline.split('\n').find(x => x.includes('scott-amenta_im-hiring-my-operating-partner'));
      ok('a post row reaches pipeline.md', Boolean(row));
      ok('with the post\'s company and role', Boolean(row) && row.includes('| Operators | BizOps Lead |'));
      const jd = row && (row.match(/\| jd: local:(jds\/[^|]+?)\s*(?:\||$)/) || [])[1];
      ok('and a jd: segment', Boolean(jd));
      ok('naming the saved post text', Boolean(jd) && existsSync(join(l.dir, jd)) && readFileSync(join(l.dir, jd), 'utf-8').includes('3+ years in operations'));
      ok('the summary logs the call and its credit', /ScrapeCreators:\s+1 call\(s\), 1 credit\(s\) charged/.test(stdout));
      ok('and the key never appears in the output', !stdout.includes(KEY) && !pipeline.includes(KEY));
      ok('the day is on the ledger', readLedger(join(l.dir, 'data', 'hiring-posts-ledger.tsv')).size === 1);
    }
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
}
