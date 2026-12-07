// @ts-check
// ScrapeCreators search plugin — one LinkedIn post search (last week) for a
// query, each post mapped to the Job shape for a person to look at:
//
//   node plugins.mjs run scrapecreators search "hiring chief of staff London"
//
// The scan's daily hiring-post source and weekly list accounts do not go
// through this hook: hiring-posts.mjs calls the same client with its own call
// caps and ledger, and reads the key from .env the same way. Each search costs
// one ScrapeCreators credit.

import { hasKey, searchLinkedInPosts, postText } from './_sc.mjs';

export default {
  async search(query, ctx) {
    const key = ctx?.env?.SCRAPECREATORS_API_KEY;
    if (!hasKey(key)) throw new Error('SCRAPECREATORS_API_KEY not set — add it to .env');
    if (ctx?.dryRun) return [];
    const { posts, creditsCharged } = await searchLinkedInPosts(query, { key });
    ctx?.log?.(`scrapecreators: ${posts.length} posts, ${creditsCharged ?? '?'} credit(s) charged`);
    return posts
      .filter(p => typeof p?.url === 'string' && p.url.startsWith('https://'))
      .map(p => ({
        title: postText(p).split('\n')[0].slice(0, 120),
        url: p.url,
        company: String(p?.author?.name || ''),
        location: '',
      }));
  },
};
