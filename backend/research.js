const MAX_RESULTS = 5;
const TIMEOUT_MS = 8000;

export function unavailableResearch() {
  return {
    status: 'unavailable',
    retrievedAt: new Date().toISOString(),
    note: 'External research was unavailable. This report uses local-model analysis only.',
    sources: [],
  };
}

export class SearxngResearch {
  constructor(baseUrl = process.env.SEARXNG_BASE_URL || 'http://127.0.0.1:8080') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async search({ title, question, signal } = {}) {
    if (signal?.aborted) throw Object.assign(new Error('Analysis cancelled.'), { code: 'CANCELLED' });

    const query = [title, question]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 280);

    if (!query) return unavailableResearch();

    try {
      const url = new URL(`${this.baseUrl}/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('format', 'json');

      const response = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.any([
          signal ?? new AbortController().signal,
          AbortSignal.timeout(TIMEOUT_MS),
        ]),
      });

      if (!response.ok) throw new Error(`SearXNG returned HTTP ${response.status}`);

      const payload = await response.json();
      const seen = new Set();
      const sources = [];

      for (const result of (Array.isArray(payload.results) ? payload.results : [])) {
        if (sources.length >= MAX_RESULTS) break;

        try {
          const parsed = new URL(result.url);
          if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.includes('.')) continue;

          const normalizedUrl = parsed.href;
          if (seen.has(normalizedUrl)) continue;
          seen.add(normalizedUrl);

          sources.push({
            title: String(result.title || 'Untitled source').slice(0, 180),
            url: normalizedUrl.slice(0, 1000),
            domain: parsed.hostname.slice(0, 100),
            snippet: String(result.content || result.snippet || '').slice(0, 450),
          });
        } catch {
          // Ignore malformed search-result URLs.
        }
      }

      return {
        status: sources.length ? 'available' : 'no_results',
        retrievedAt: new Date().toISOString(),
        note: sources.length
          ? 'Search results are unverified research leads. Snippets are not independently verified facts.'
          : 'The search completed but returned no usable results.',
        sources,
      };
    } catch (error) {
      if (signal?.aborted) {
        throw Object.assign(new Error('Analysis cancelled.'), { code: 'CANCELLED' });
      }
      console.warn('[forkcast-research] Search unavailable:', error.message);
      return unavailableResearch();
    }
  }
}
