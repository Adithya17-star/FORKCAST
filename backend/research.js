import { isIP } from 'node:net';

const MAX_RESULTS = 5;
const MAX_CONTENT_CHARS = 12000;
const MAX_RESPONSE_BYTES = 1_000_000;
const SEARCH_TIMEOUT_MS = 8000;
const PAGE_TIMEOUT_MS = 10000;

export function unavailableResearch() {
  return {
    status: 'unavailable',
    retrievedAt: new Date().toISOString(),
    note: 'External research was unavailable. This report uses local-model analysis only.',
    sources: [],
  };
}

function isPublicWebUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (url.username || url.password) return false;

    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      !host.includes('.')
    ) return false;

    const ipVersion = isIP(host);
    if (ipVersion === 4) {
      const octets = host.split('.').map(Number);
      const [a, b] = octets;
      if (
        a === 0 || a === 10 || a === 127 ||
        a >= 224 || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) return false;
    }
    if (ipVersion === 6 && (
      host === '::1' || host === '::' ||
      host.startsWith('fc') || host.startsWith('fd') ||
      host.startsWith('fe80:')
    )) return false;

    return true;
  } catch {
    return false;
  }
}

async function readLimitedBody(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return '';

  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('Page response exceeded the size limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
      const code = Number.parseInt(n, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function extractPageText(html) {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<(br|\/p|\/div|\/article|\/section|\/h[1-6]|\/li|\/tr)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[\t ]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_CONTENT_CHARS);
}

async function retrievePage(source, signal) {
  if (!isPublicWebUrl(source.url)) {
    return { ...source, contentStatus: 'rejected_url', content: '' };
  }

  try {
    const response = await fetch(source.url, {
      headers: {
        Accept: 'text/html, text/plain;q=0.9',
        'User-Agent': 'FORKCAST-Research/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.any([
        signal ?? new AbortController().signal,
        AbortSignal.timeout(PAGE_TIMEOUT_MS),
      ]),
    });

    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return { ...source, contentStatus: 'redirect_not_followed', content: '' };
    }

    if (!response.ok) {
      await response.body?.cancel();
      return { ...source, contentStatus: 'http_error', content: '' };
    }

    const type = response.headers.get('content-type') || '';
    if (!/(text\/html|text\/plain|application\/xhtml\+xml)/i.test(type)) {
      await response.body?.cancel();
      return { ...source, contentStatus: 'unsupported_content_type', content: '' };
    }

    const body = await readLimitedBody(response, MAX_RESPONSE_BYTES);
    const content = /text\/plain/i.test(type) ? body.trim().slice(0, MAX_CONTENT_CHARS) : extractPageText(body);

    return {
      ...source,
      contentStatus: content.length >= 100 ? 'retrieved' : 'insufficient_content',
      content,
    };
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Analysis cancelled.'), { code: 'CANCELLED' });
    return {
      ...source,
      contentStatus: 'retrieval_failed',
      content: '',
    };
  }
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
          AbortSignal.timeout(SEARCH_TIMEOUT_MS),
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
          if (!isPublicWebUrl(parsed.href)) continue;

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

      const retrievedSources = await Promise.all(
        sources.map((source) => retrievePage(source, signal))
      );

      const retrievedCount = retrievedSources.filter(
        (source) => source.contentStatus === 'retrieved'
      ).length;

      return {
        status: sources.length ? 'available' : 'no_results',
        retrievedAt: new Date().toISOString(),
        note: retrievedCount
          ? `${retrievedCount} of ${sources.length} pages yielded readable content. Retrieved content and search snippets remain unverified until independently evaluated.`
          : 'Search results are unverified research leads. No source content was successfully retrieved.',
        sources: retrievedSources,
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
