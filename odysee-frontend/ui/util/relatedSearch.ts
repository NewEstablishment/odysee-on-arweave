const RECOMMENDATION_TAG_LIMIT = 5;
const RECOMMENDATION_QUERY_LIMIT = 512;
const RECOMMENDATION_WORD_LIMIT = 16;

export function getRecommendationSearchQuery(title: string, tags: Array<string> | null | undefined = []): string {
  const normalizedTitle = normalizeRecommendationTerm(title);
  const queryParts: Array<string> = [];
  const seen = new Set<string>();
  let tagCount = 0;

  for (const rawTag of Array.isArray(tags) ? tags : []) {
    if (tagCount >= RECOMMENDATION_TAG_LIMIT) break;
    const tag = normalizeRecommendationTerm(rawTag);
    const normalizedTag = tag.toLocaleLowerCase();
    if (!tag || seen.has(normalizedTag)) continue;

    queryParts.push(tag);
    seen.add(normalizedTag);
    tagCount += 1;
  }

  if (normalizedTitle) queryParts.push(normalizedTitle);

  // Keep generated recommendations within the node's word budget. User
  // searches go directly to the index with their entire query.
  const query = queryParts.join(' ').normalize('NFKC').slice(0, RECOMMENDATION_QUERY_LIMIT);
  let words = 0;
  for (const match of query.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    if (++words > RECOMMENDATION_WORD_LIMIT) return query.slice(0, match.index).trim();
  }
  return query.trim();
}

function normalizeRecommendationTerm(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}
