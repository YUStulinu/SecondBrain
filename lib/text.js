/**
 * text.js — normalization, rough token counting, and snippet highlighting.
 */

/** Strips diacritics and lowercases, so "conexiune" matches "conexiúne". */
function normalize(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cleans up text extracted from a document without destroying its structure. */
function cleanText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')            // non-breaking spaces
    .replace(/[\u200b-\u200d\ufeff]/g, '') // zero-width junk from PDFs
    .replace(/(\w)-\n(\w)/g, '$1$2')    // words hyphenated across a line break
    .replace(/[ \t]+/g, ' ')
    .split('\n').map((l) => l.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Token count, estimated rather than measured.
 *
 * A real tokenizer would mean shipping one per model. For deciding chunk
 * sizes and prompt budgets, ~4 characters per token is close enough in
 * English and a little pessimistic in Romanian, which is the safe direction.
 */
function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/** Meaningful words from a query, for highlighting and for FTS. */
function queryTerms(query) {
  const stop = new Set([
    'the', 'and', 'for', 'with', 'what', 'when', 'where', 'which', 'that', 'this', 'from', 'are', 'was', 'how', 'does', 'did', 'about',
    'care', 'este', 'sunt', 'pentru', 'despre', 'unde', 'cand', 'cum', 'ce', 'in', 'la', 'de', 'si', 'sau', 'era', 'fost', 'mai', 'cu', 'pe', 'un', 'o'
  ]);
  return [...new Set(
    normalize(query).split(/[^a-z0-9+#._-]+/).filter((w) => w.length >= 3 && !stop.has(w))
  )];
}

/**
 * Builds a short excerpt centred on the first query term found, with the
 * matched words wrapped in <mark>. Returns HTML-safe output.
 */
function highlight(text, query, { window = 320 } = {}) {
  const terms = queryTerms(query);
  const normText = normalize(text);

  let start = 0;
  for (const term of terms) {
    const at = normText.indexOf(term);
    if (at >= 0) {
      start = Math.max(0, at - Math.floor(window / 3));
      break;
    }
  }

  let end = Math.min(text.length, start + window);
  // Prefer to start and end on word boundaries.
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space > 0 && space - start < 25) start = space + 1;
  }
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end);
    if (space > start) end = space;
  }

  const excerpt = text.slice(start, end);
  let html = escapeHtml(excerpt);

  for (const term of terms) {
    // Match the term ignoring diacritics: build a pattern that accepts any
    // accented form of each letter.
    const pattern = term.split('').map((ch) => {
      if (!/[a-z]/.test(ch)) return escapeRegExp(ch);
      const variants = { a: 'aăâáà', i: 'iîí', s: 'sș', t: 'tț', e: 'eé' }[ch];
      return variants ? `[${variants}${variants.toUpperCase()}]` : `[${ch}${ch.toUpperCase()}]`;
    }).join('');
    html = html.replace(new RegExp(`(?<![\\p{L}\\d])(${pattern})(?![\\p{L}\\d])`, 'gu'), '<mark>$1</mark>');
  }

  return {
    html: (start > 0 ? '…' : '') + html + (end < text.length ? '…' : ''),
    start,
    end
  };
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NEGATIONS = new Set([
  'no', 'not', 'nor', 'never', 'none', 'nothing', 'nobody', 'neither', 'cannot', 'without',
  'nu', 'nici', 'niciodata', 'nimic', 'nimeni', 'fara'
]);
const NUMBER_WORDS = new Set(('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen ' +
  'fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand ' +
  'million billion half double twice unu doi doua trei patru cinci sase sapte opt noua zece suta mie milion').split(' '));
// Words that change what a sentence says when added, left out or changed: numbers and negations.
const critical = (w) => /\d/.test(w) || NEGATIONS.has(w) || NUMBER_WORDS.has(w) || w.endsWith("n't");

/** Whole words, numbers kept whole ("1.234,50"), apostrophes inside words kept ("don't"). */
function words(str) {
  return normalize(str).replace(/[‘’]/g, "'")
    .match(/\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{N}]+(?:'\p{L}+)?/gu) || [];
}

/** Longest common subsequence of a and b: its length and the first and last index used in b. */
function lcs(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0, j = 0, first = -1, last = -1;
  while (i < n && j < m) {
    if (a[i] === b[j]) { if (first < 0) first = j; last = j; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return { length: dp[0][0], first, last };
}

/**
 * Checks that a quoted sentence really came from the given text. Used to
 * verify the model's citations rather than trusting them.
 *
 * Small differences are allowed (a dropped comma or filler word, a line
 * break): 85% of the quote's words must be found in the text as whole words,
 * in the quote's order, close together. Numbers and negations must match
 * exactly within that stretch, so "60 days" does not pass for "90 days" and
 * "need approval" does not pass for "need no approval".
 */
function quoteAppearsIn(quote, text) {
  if (normalize(quote).length < 8) return false;
  const q = words(quote);
  const t = words(text);
  if (q.length < 3) return false;
  const span = Math.ceil(q.length * 1.25) + 1;
  const qCritical = q.filter(critical).sort().join(' ');
  for (let s = 0; s < t.length; s++) {
    if (!q.includes(t[s])) continue; // a stretch starts on a word of the quote
    const win = t.slice(s, s + span);
    const m = lcs(q, win);
    if (m.length / q.length < 0.85) continue;
    const tCritical = win.slice(m.first, m.last + 1).filter(critical).sort().join(' ');
    if (tCritical === qCritical) return true;
  }
  return false;
}

module.exports = {
  normalize, cleanText, estimateTokens, queryTerms,
  highlight, escapeHtml, quoteAppearsIn
};
