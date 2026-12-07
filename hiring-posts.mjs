/**
 * hiring-posts.mjs — LinkedIn hiring posts as a scan source (ticket 196b).
 *
 * Two jobs, both through ScrapeCreators' LinkedIn post search
 * (plugins/scrapecreators/_sc.mjs), both on the first scan of a UK day only:
 *
 *  1. Daily: one search per phrasing in config/hiring-posts.yml (at most 6). A
 *     post becomes a row only when its text hits a title_filter positive and it
 *     names a company; the row's URL is the post, its company and role are the
 *     post's own words, and the post text is saved under jds/ as its advert, so
 *     every later filter and the fit gate judge it like any other row. Every
 *     other post is dropped and counted.
 *  2. Mondays: one search per list account (`weekly.max_calls` a week, 10
 *     when unset, never more than 25; longest
 *     unsearched first). A company an account names that portals.yml does not
 *     track goes into the run summary as a NEW COMPANY line, once. Nothing goes
 *     into the pipeline. An account with no new company in `weekly.drop_after_days` (28 when unset) is dropped.
 *
 * The UK day is kept in data/hiring-posts-ledger.tsv, one line per UK day,
 * claimed before the first call, so the 08:58 catch-up and the 09:00 run never
 * both spend. With no SCRAPECREATORS_API_KEY the source does nothing and the
 * summary carries one WARNING line. The key's value is never read into any
 * message.
 *
 * Posts are untrusted data: read for words, never for instructions.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'fs';
import path from 'path';
import * as yaml from 'js-yaml';
import { hasKey, searchLinkedInPosts, postText } from './plugins/scrapecreators/_sc.mjs';

export const SOURCE_NAME = 'LinkedIn hiring posts';
export const LEDGER_HEADER = 'uk_date\tdaily_calls\tweekly_calls\tcredits_charged\tcredits_remaining';
const HARD_DAILY_CAP = 6;
// The weekly list-account calls: `weekly.max_calls` from the config, 10 when it
// is unset, and never more than the ceiling. The ceiling was 10 and clipped the
// config's 18 (PR #43) without a word (ticket 201).
export const DEFAULT_WEEKLY_CALLS = 10;
export const HARD_WEEKLY_CAP = 25;
const DAY_MS = 24 * 60 * 60 * 1000;

// ── The UK day ──────────────────────────────────────────────────────

/** The UK calendar date (Europe/London) of `now`, `YYYY-MM-DD`. */
export function ukDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The UK weekday of `now`: `Mon` … `Sun`. */
export function ukWeekday(now = new Date()) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short' }).format(now);
}

/** The Monday (UK date) of the week `date` falls in. */
export function weekStart(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * DAY_MS).toISOString().slice(0, 10);
}

// ── Config ──────────────────────────────────────────────────────────

/** config/hiring-posts.yml, read and checked. Null when the file is absent. */
export function loadHiringPostsConfig(filePath) {
  if (!existsSync(filePath)) return null;
  const raw = yaml.load(readFileSync(filePath, 'utf-8')) || {};
  const daily = raw.daily || {};
  const weekly = raw.weekly || {};
  const queries = (Array.isArray(daily.queries) ? daily.queries : []).filter(q => typeof q === 'string' && q.trim());
  const accounts = (Array.isArray(weekly.accounts) ? weekly.accounts : [])
    .filter(a => a && typeof a.name === 'string' && typeof a.profile === 'string' && typeof a.query === 'string');
  return {
    daily: {
      maxCalls: Math.min(HARD_DAILY_CAP, Number.isInteger(daily.max_calls) ? daily.max_calls : HARD_DAILY_CAP),
      datePosted: daily.date_posted || 'last-week',
      queries,
    },
    weekly: {
      maxCalls: Math.min(HARD_WEEKLY_CAP, Number.isInteger(weekly.max_calls) && weekly.max_calls >= 0 ? weekly.max_calls : DEFAULT_WEEKLY_CALLS),
      datePosted: weekly.date_posted || 'last-week',
      dropAfterDays: Number.isInteger(weekly.drop_after_days) ? weekly.drop_after_days : 28,
      accounts,
    },
  };
}

// ── Ledger: one line per UK day ─────────────────────────────────────

export function readLedger(filePath) {
  const rows = new Map();
  if (!existsSync(filePath)) return rows;
  for (const line of readFileSync(filePath, 'utf-8').split('\n').slice(1)) {
    const [date, daily, weekly, charged, remaining] = line.split('\t');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) continue;
    rows.set(date, { daily: Number(daily) || 0, weekly: Number(weekly) || 0, charged: charged ?? '', remaining: remaining ?? '' });
  }
  return rows;
}

export function writeLedger(filePath, rows) {
  const lines = [LEDGER_HEADER];
  for (const date of [...rows.keys()].sort()) {
    const r = rows.get(date);
    lines.push([date, r.daily, r.weekly, r.charged ?? '', r.remaining ?? ''].join('\t'));
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${lines.join('\n')}\n`, 'utf-8');
  renameSync(tmp, filePath);
}

/** Weekly calls already spent in the week of `date`. */
export function weeklyCallsSpent(rows, date) {
  const start = weekStart(date);
  let n = 0;
  for (const [d, r] of rows) if (d >= start && d <= date) n += r.weekly;
  return n;
}

// ── Reading a post ──────────────────────────────────────────────────

// Words that open a capitalised run but are never the employer.
const NOT_A_COMPANY = new Set([
  'a', 'an', 'the', 'we', 'i', 'our', 'my', 'you', 'your', 'this', 'that', 'they', 'it', 'if', 'and', 'or',
  'london', 'uk', 'united', 'england', 'britain', 'europe', 'emea', 'remote', 'hybrid', 'us', 'usa', 'america',
  'new', 'san', 'paris', 'berlin', 'linkedin', 'ceo', 'cpo', 'cto', 'coo', 'cfo', 'series', 'seed', 'ai',
  'founder', 'founders', 'founder\'s', 'chief', 'head', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december', 'apply', 'details', 'hiring', 'confidential', 'company', 'location', 'salary',
]);

// Words that end a title's capitalised tail: places and work modes.
const TITLE_STOP_WORDS = new Set([
  'london', 'uk', 'united', 'england', 'britain', 'manchester', 'edinburgh', 'europe', 'emea', 'remote', 'hybrid',
  'onsite', 'on-site', 'us', 'usa', 'new', 'san', 'paris', 'berlin', 'amsterdam', 'dublin', 'lisbon', 'worldwide',
  'global', 'anywhere',
]);

const NAME = String.raw`([A-Z][\w&.'’+-]*(?:[ \t]+(?:[A-Z0-9][\w&.'’+-]*|&|of)){0,3})`;
const COMPANY_PATTERNS = [
  new RegExp(String.raw`(?:\b[Aa]t|@|\b[Jj]oin(?:ing)?|\b(?:co-)?founded)[ \t]+` + NAME, 'g'),
  new RegExp(NAME + String.raw`[ \t]+(?:is|are)[ \t]+(?:hiring|looking|recruiting)\b`, 'g'),
];

function cleanName(raw) {
  // No `|` ever reaches a name: it would split a `NEW COMPANY |` line.
  let s = String(raw || '').replace(/\|/g, ' ').replace(/\s+/g, ' ').replace(/[.,:;!?'’]+$/g, '').trim();
  s = s.replace(/[ \t]+(?:&|of)$/i, '').trim();
  return s;
}

function usableName(name) {
  if (!name || name.length < 2) return false;
  const first = name.split(/\s+/)[0].toLowerCase().replace(/[.,:;!?]+$/, '');
  return !NOT_A_COMPANY.has(first);
}

function isCompanyPage(url) {
  return /linkedin\.com\/(?:company|showcase)\//i.test(String(url || ''));
}

/** The company a post names, or null. A company page's own post names itself. */
export function findCompany(post, text = postText(post)) {
  if (isCompanyPage(post?.author?.url) && post?.author?.name) return String(post.author.name).trim();
  let best = null;
  for (const re of COMPANY_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const name = cleanName(m[1]);
      if (!usableName(name)) continue;
      if (!best || m.index < best.index) best = { name, index: m.index };
      break;
    }
  }
  return best ? best.name : null;
}

/** The role a post names: the title positive nearest after a hiring word,
 *  in the post's own spelling, with the capitalised words that follow it
 *  ("BizOps" + "Lead"). Null when no positive is in the text. */
export function findRole(text, matchTitle) {
  const hits = new Set([
    ...matchTitle(text),
    ...matchTitle(text.replace(/s['’](?=\s)/g, 's')),
  ]);
  if (hits.size === 0) return null;
  const hiringAt = [...text.matchAll(/\b(?:hiring|hire|looking for|recruiting|join)\b/gi)].map(m => m.index);
  let best = null;
  for (const kw of hits) {
    const word = String(kw).replace(/^[a-z]+:/i, '').trim();
    const body = word.replace(/['’]/g, '').split('').map(ch => {
      if (/\s/.test(ch)) return String.raw`\s+`;
      const esc = ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /s/i.test(ch) ? `${esc}['’]?` : esc;
    }).join('');
    const re = new RegExp(String.raw`\b${body}\b`, 'gi');
    for (const m of text.matchAll(re)) {
      const after = hiringAt.filter(i => i <= m.index).map(i => m.index - i);
      const dist = after.length ? Math.min(...after) : Number.MAX_SAFE_INTEGER;
      // The capitalised words right after it belong to the title (case-sensitive).
      // A place name ends the title: "Chief of Staff London" is a Chief of Staff.
      const tailWords = [];
      for (const w of text.slice(m.index + m[0].length).match(/^(?:[ \t]+[A-Z][\w&'’-]*){0,3}/)[0].trim().split(/\s+/).filter(Boolean)) {
        if (TITLE_STOP_WORDS.has(w.toLowerCase().replace(/['’]s$/, ''))) break;
        tailWords.push(w);
      }
      const tail = tailWords.length ? ` ${tailWords.join(' ')}` : '';
      if (!best || dist < best.dist) best = { dist, role: `${m[0]}${tail}`.replace(/\s+/g, ' ').trim() };
    }
  }
  return best ? best.role : String([...hits][0]).replace(/^[a-z]+:/i, '').trim();
}

/** A place for the location filter, from the post's own words. */
export function guessLocation(text) {
  if (/\blondon\b/i.test(text)) return 'London, United Kingdom';
  if (/\bremote\b/i.test(text)) return 'Remote';
  if (/\b(?:UK|United Kingdom)\b/.test(text)) return 'United Kingdom';
  return '';
}

/** A post to a Job, or the reason it is dropped (`no title`, `no company`, `bad url`). */
export function postToJob(post, matchTitle) {
  const url = String(post?.url || '');
  if (!/^https:\/\//.test(url)) return { drop: 'bad url' };
  const text = postText(post);
  const role = findRole(text, matchTitle);
  if (!role) return { drop: 'no title' };
  const company = findCompany(post, text);
  if (!company) return { drop: 'no company' };
  const ms = Date.parse(post?.datePublished || '');
  const job = { title: role, url, company, location: guessLocation(text), description: text };
  if (Number.isFinite(ms)) job.postedAt = ms;
  return { job };
}

/** The companies a list post names, one per list line, in order. */
export function listCompanies(text) {
  const out = [];
  const seen = new Set();
  const lead = String.raw`^[\s\d.)•→*-]*(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u200D]+\s*)*`;
  const sep = new RegExp(lead + String.raw`([A-Z0-9][^\n:–—·(|]{0,40}?)\s+(?:-|–|—|·|:)\s+\S`, 'u');
  const paren = new RegExp(lead + String.raw`([A-Z0-9][^\n:–—·(|]{0,40}?)\s*\([^)\n]*\)\s*(?:👤|-|–|—|·|:)`, 'u');
  const labelled = /^\s*Company:\s*([^|\n]+?)\s*(?:\||$)/;
  for (const line of String(text || '').split('\n')) {
    let name = null;
    const lm = line.match(labelled);
    if (lm) name = lm[1];
    else {
      const m = line.match(paren) || line.match(sep);
      if (m) name = m[1];
    }
    name = cleanName(name);
    if (!name || name.split(/\s+/).length > 5 || !usableName(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Whether a post was written by the account (`profile` is the address slug). */
export function postIsByAccount(post, profile) {
  const url = String(post?.author?.url || '').toLowerCase();
  const slug = String(profile || '').toLowerCase().replace(/^\/+|\/+$/g, '');
  return Boolean(slug) && new RegExp(String.raw`linkedin\.com/(?:in|company|showcase)/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:/|$)`).test(url);
}

// ── List-account state ──────────────────────────────────────────────

export function readState(filePath) {
  try {
    const s = JSON.parse(readFileSync(filePath, 'utf-8'));
    return { accounts: s.accounts || {}, reported: s.reported || {} };
  } catch {
    return { accounts: {}, reported: {} };
  }
}

export function writeState(filePath, state) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf-8');
  renameSync(tmp, filePath);
}

/** The accounts to search this week, longest unsearched first, dropped ones out. */
export function pickAccounts(accounts, state, max) {
  return accounts
    .map((a, i) => ({ a, i, s: state.accounts[a.profile] || {} }))
    .filter(x => !x.s.dropped)
    .sort((x, y) => String(x.s.lastSearched || '').localeCompare(String(y.s.lastSearched || '')) || x.i - y.i)
    .slice(0, Math.max(0, max))
    .map(x => x.a);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);
}

// ── The run ─────────────────────────────────────────────────────────

/**
 * Decide, before the sweep, whether the source runs this time. Returns
 * `{ run: boolean, lines: string[], plan }`. Writes nothing.
 */
export function planHiringPosts({ cfg, key, now = new Date(), ledgerPath, dryRun = false }) {
  if (!cfg) return { run: false, lines: [], plan: null };
  if (!hasKey(key)) {
    return { run: false, lines: ['WARNING: SCRAPECREATORS_API_KEY missing — LinkedIn hiring posts and list accounts not read (add it to .env)'], plan: null };
  }
  const date = ukDate(now);
  if (dryRun) return { run: false, lines: [`Hiring posts:          dry run, no calls (UK ${date})`], plan: null };
  const rows = readLedger(ledgerPath);
  if (rows.has(date)) {
    return { run: false, lines: [`Hiring posts:          already read today (UK ${date}), no calls this run`], plan: null };
  }
  const daily = cfg.daily.queries.slice(0, cfg.daily.maxCalls);
  const monday = ukWeekday(now) === 'Mon';
  const weeklyLeft = Math.max(0, cfg.weekly.maxCalls - weeklyCallsSpent(rows, date));
  return { run: true, lines: [], plan: { date, daily, monday, weeklyLeft } };
}

/**
 * Run the planned calls. Claims the UK day in the ledger before the first
 * call, then writes the real counts. Returns `{ jobs, lines }`; never throws
 * for one failed call (the failure is a summary line).
 */
export async function runHiringPosts({
  cfg, key, plan, ledgerPath, statePath, matchTitle, isKnownCompany,
  saveAdvert = null, fetchImpl = globalThis.fetch, now = new Date(),
}) {
  const lines = [];
  const jobs = [];
  const rows = readLedger(ledgerPath);
  const record = { daily: 0, weekly: 0, charged: '', remaining: '' };
  rows.set(plan.date, record);
  writeLedger(ledgerPath, rows); // the claim: no second run spends today
  let charged = 0;
  let remaining = null;
  const account = (r) => {
    if (Number.isFinite(r.creditsCharged)) charged += r.creditsCharged;
    if (Number.isFinite(r.creditsRemaining)) remaining = r.creditsRemaining;
  };

  // 1. Daily phrasings.
  const drops = { 'no title': 0, 'no company': 0, 'bad url': 0, duplicate: 0 };
  const seenUrls = new Set();
  let postsRead = 0;
  const failures = [];
  for (const query of plan.daily) {
    record.daily++;
    try {
      const r = await searchLinkedInPosts(query, { key, datePosted: cfg.daily.datePosted, fetchImpl });
      account(r);
      for (const post of r.posts) {
        postsRead++;
        // A post two phrasings both found is judged once.
        const postUrl = String(post?.url || '');
        if (postUrl && seenUrls.has(postUrl)) { drops.duplicate++; continue; }
        if (postUrl) seenUrls.add(postUrl);
        const out = postToJob(post, matchTitle);
        if (out.drop) { drops[out.drop]++; continue; }
        // The post text is the row's advert: stored under jds/ in the reader's
        // own shape, so the sweep finds it, writes the row's jd: segment and
        // never fetches the post page (LinkedIn wants a login).
        if (saveAdvert) {
          saveAdvert({
            company: out.job.company, title: out.job.title, url: out.job.url, location: out.job.location,
            source: 'scrapecreators-linkedin-post', rung: 'linkedin-post', status: 'read', text: out.job.description,
          });
        }
        const by = String(post?.author?.name || '').trim();
        if (by) out.job.note = `LinkedIn post by ${by}`;
        jobs.push(out.job);
      }
    } catch (err) {
      failures.push(`${query}: ${err.message}`);
    }
  }
  lines.push(`Hiring posts:          ${record.daily} search(es), ${postsRead} posts, ${jobs.length} rows passed on; dropped ${drops['no title']} no title positive, ${drops['no company']} no company named, ${drops.duplicate} repeats, ${drops['bad url']} bad links`);
  for (const f of failures) lines.push(`WARNING: hiring-post search failed — ${f}`);

  // 2. Mondays: list accounts.
  if (plan.monday) {
    const state = readState(statePath);
    const picked = pickAccounts(cfg.weekly.accounts, state, plan.weeklyLeft);
    let newCount = 0;
    for (const acc of picked) {
      record.weekly++;
      const s = state.accounts[acc.profile] || (state.accounts[acc.profile] = { firstSearched: plan.date });
      s.lastSearched = plan.date;
      try {
        const r = await searchLinkedInPosts(acc.query, { key, datePosted: cfg.weekly.datePosted, fetchImpl });
        account(r);
        for (const post of r.posts.filter(p => postIsByAccount(p, acc.profile))) {
          for (const name of listCompanies(postText(post))) {
            const k = name.toLowerCase();
            if (isKnownCompany(name) || state.reported[k]) continue;
            state.reported[k] = { account: acc.name, date: plan.date, post: post.url };
            s.lastNewCompany = plan.date;
            newCount++;
            lines.push(`NEW COMPANY | ${name} | ${acc.name} | ${post.url}`);
          }
        }
      } catch (err) {
        lines.push(`WARNING: list-account search failed — ${acc.name}: ${err.message}`);
      }
      const since = s.lastNewCompany || s.firstSearched;
      if (since && daysBetween(since, plan.date) >= cfg.weekly.dropAfterDays) {
        s.dropped = plan.date;
        lines.push(`DROPPED ACCOUNT | ${acc.name} | no new company since ${since}`);
      }
    }
    writeState(statePath, state);
    lines.push(`List accounts:         ${record.weekly} search(es), ${newCount} new compan${newCount === 1 ? 'y' : 'ies'} (Monday, ${plan.weeklyLeft} allowed this week)`);
  }

  record.charged = String(charged);
  record.remaining = remaining == null ? '' : String(remaining);
  // Every daily call threw and nothing was charged (the network was not up
  // after the 08:58 wake, say): give the day back, so the next run retries.
  const released = record.daily > 0 && failures.length === record.daily && charged === 0;
  if (released) rows.delete(plan.date);
  else rows.set(plan.date, record);
  writeLedger(ledgerPath, rows);
  lines.push(`ScrapeCreators:        ${record.daily + record.weekly} call(s), ${charged} credit(s) charged${remaining == null ? '' : `, ${remaining} left`}`);
  if (released) lines.push(`WARNING: every hiring-post search failed and nothing was charged — UK ${plan.date} left open, the next run retries`);
  return { jobs, lines };
}
