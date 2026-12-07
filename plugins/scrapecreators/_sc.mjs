// ScrapeCreators transport helper — one LinkedIn post search per call.
// Used by the scrapecreators plugin (plugins/scrapecreators/index.mjs) and by
// the scan's hiring-post source (hiring-posts.mjs). Files prefixed with _ are
// never discovered as plugins.
//
// Egress note, as in plugins/apify/_apify.mjs: this helper keeps its own fetch,
// but every request is built from the single hardcoded base below, so it can
// only reach api.scrapecreators.com. The manifest's allowedHosts mirrors that.
//
// The key travels in the x-api-key header only, never in the URL, and no error
// or log line built here contains it.

const SC_API_BASE = 'https://api.scrapecreators.com';
const SEARCH_POSTS_PATH = '/v1/linkedin/search/posts';
const PER_REQUEST_TIMEOUT_MS = 30_000;
const DATE_POSTED = new Set(['last-hour', 'last-day', 'last-week', 'last-month', 'last-year']);

export function hasKey(key) {
  return typeof key === 'string' && key.trim().length > 0;
}

/** The request URL for one search. Exported for the tests. */
export function searchPostsUrl(query, datePosted = 'last-week') {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('scrapecreators: empty query');
  if (!DATE_POSTED.has(datePosted)) throw new Error(`scrapecreators: unknown date_posted ${JSON.stringify(datePosted)}`);
  const url = new URL(SEARCH_POSTS_PATH, SC_API_BASE);
  url.searchParams.set('query', q);
  url.searchParams.set('date_posted', datePosted);
  return url.toString();
}

/**
 * One LinkedIn post search. Returns `{ posts, creditsCharged, creditsRemaining }`.
 * `fetchImpl` is the test seam; it defaults to the global fetch.
 * Throws on a non-2xx answer or a reply that is not a post list, with the
 * status and the start of the body, never the key.
 */
export async function searchLinkedInPosts(query, { key, datePosted = 'last-week', fetchImpl = globalThis.fetch, timeoutMs = PER_REQUEST_TIMEOUT_MS } = {}) {
  if (!hasKey(key)) throw new Error('scrapecreators: SCRAPECREATORS_API_KEY missing');
  const url = searchPostsUrl(query, datePosted);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchImpl(url, { headers: { 'x-api-key': key, accept: 'application/json' }, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const err = new Error(`scrapecreators: HTTP ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('scrapecreators: reply was not JSON');
  }
  if (!body || !Array.isArray(body.posts)) throw new Error('scrapecreators: reply has no posts list');
  return {
    posts: body.posts,
    creditsCharged: Number.isFinite(body.credits_charged) ? body.credits_charged : null,
    creditsRemaining: Number.isFinite(body.credits_remaining) ? body.credits_remaining : null,
  };
}

/** A post's full text: the poster's words, then the reshared post's, if any. */
export function postText(post) {
  const parts = [post?.description, post?.name]
    .filter(s => typeof s === 'string' && s.trim())
    .map(s => s.trim());
  return [...new Set(parts)].join('\n\n');
}
