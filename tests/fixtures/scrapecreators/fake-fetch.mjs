// Test preload (node --import): answers requests to api.scrapecreators.com from
// the fixture named in SC_FAKE_FIXTURE and passes every other request through.
// Used only by tests/hiring-posts.test.mjs's end-to-end scan; no network, no key.
import { readFileSync, appendFileSync } from 'fs';

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.host !== 'api.scrapecreators.com') return realFetch(input, init);
  if (process.env.SC_FAKE_CALLS) appendFileSync(process.env.SC_FAKE_CALLS, `${url.searchParams.get('query')}\n`);
  const body = readFileSync(process.env.SC_FAKE_FIXTURE, 'utf-8');
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
};
