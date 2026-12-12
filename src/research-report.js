export function researchLinks(research) {
  return (research?.sources ?? []).map((source) => {
    try {
      const url = new URL(source.url);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
        return { ...source, url: url.href };
      }
    } catch { /* Preserve the evidence text without a clickable URL. */ }
    return { ...source, url: null };
  });
}

const inline = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/[\\[\]]/g, '\\$&');

export function researchMarkdown(research) {
  const sources = researchLinks(research);
  const summary = research?.status === 'available'
    ? 'External research was used. Search results and retrieved material are unverified.'
    : research?.status === 'no_results' ? 'External research returned no usable sources.'
      : research?.status === 'unavailable' ? 'External research was unavailable.' : 'Research status was unrecorded.';
  const rows = sources.map((source) => {
    const title = inline(source.title || source.domain || 'Source');
    const label = source.contentStatus === 'retrieved' ? 'page retrieved' : 'search result only';
    return `- ${source.url ? `[${title}](<${source.url}>)` : title} · ${label}${source.snippet ? ` — ${inline(source.snippet)}` : ''}`;
  });
  return ['## External research', summary, research?.note, rows.join('\n')].filter(Boolean).join('\n\n');
}

export function safeReportMarkdown(markdown) {
  return markdown
    .replace(/<(?!https?:\/\/)(?=[A-Za-z/!?])/gi, '&lt;')
    .replace(/!\[/g, '\\![')
    .replace(/\]\(\s*(?:<)?(?:javascript|data|vbscript|file):/gi, ']\\(');
}
