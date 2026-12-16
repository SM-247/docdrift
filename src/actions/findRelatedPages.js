/**
 * Rovo action handler for `find_related_pages`.
 *
 * Discovers Confluence pages related to a Jira issue from multiple sources
 * (Jira remote links, CQL text search using terms extracted from the issue,
 * and an optional user-supplied Confluence URL or page ID), fetches each
 * page via Confluence REST API v2 in `atlas_doc_format`, converts it to
 * compact plain text using `adfToPlainText`, and returns structured plain text
 * so Doc Drift can compare the page against Jira changes.
 */

import api, { route } from '@forge/api';
import { adfToPlainText } from '../utils/adfToPlainText.js';

const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;
const NUMERIC_ID_PATTERN = /^\d+$/;
const SPACE_KEY_PATTERN = /^[A-Za-z0-9_~-]+$/;
const MAX_SEARCH_TERMS = 6;
const PRECISE_TERM_COUNT = 2;
const MAX_CQL_RESULTS = 10;
const MAX_PAGES_TO_FETCH = 8;
const MAX_PAGE_TEXT_LENGTH = 3000;

const SOURCE_PRIORITY = {
  user_input: 0,
  remote_link: 1,
  space_sweep: 2,
  cql_precise: 3,
  cql_broad: 4,
};

// Common English and generic Jira words excluded when picking CQL search terms.
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'upon',
  'when', 'what', 'where', 'which', 'while', 'will', 'would', 'should', 'could',
  'have', 'has', 'had', 'been', 'being', 'are', 'was', 'were', 'not', 'but',
  'can', 'all', 'any', 'use', 'using', 'used', 'add', 'added', 'update',
  'updated', 'fix', 'fixed', 'change', 'changed', 'changes', 'make', 'made',
  'issue', 'ticket', 'jira', 'confluence', 'page', 'pages', 'doc', 'docs',
  'documentation', 'need', 'needs', 'needed', 'see', 'also', 'new', 'old',
  'more', 'less', 'than', 'then', 'only', 'just', 'like', 'such', 'each',
  'other', 'some', 'about', 'after', 'before', 'between', 'under', 'over',
  'you', 'your', 'our', 'they', 'their', 'them', 'its', 'who', 'why', 'how',
  'out', 'off', 'per', 'via', 'nor', 'yet', 'both', 'few', 'many', 'most',
  'much', 'very', 'too', 'same', 'own', 'here', 'there', 'these', 'those',
  'because', 'since', 'until', 'through', 'during', 'without', 'within',
  'against', 'above', 'below', 'does', 'did', 'doing', 'done', 'may',
  'might', 'must', 'shall', 'cannot', 'instead', 'please', 'thanks',
  'currently', 'etc',
]);

/**
 * Extracts a numeric Confluence page ID from a supported Confluence URL or ID string.
 *
 * Supported formats:
 * - Numeric page ID, e.g. `123456789`
 * - `viewpage.action?pageId=<id>` (with or without `/wiki` prefix)
 * - `/spaces/<KEY>/pages/<id>` or `/spaces/<KEY>/pages/<id>/<title>`
 *
 * @param {string} rawInput - Raw URL or page ID string.
 * @param {object} [options] - Validation options.
 * @param {string} [options.siteOrigin] - Expected Atlassian site origin (e.g. `https://site.atlassian.net`).
 * @param {boolean} [options.allowRelative] - Whether to allow relative paths like `/wiki/spaces/...`.
 * @returns {{ ok: boolean, pageId?: string, url?: string, reason?: string }} Parse result.
 */
export function parseConfluencePageReference(rawInput, options = {}) {
  const { siteOrigin = '', allowRelative = false } = options;

  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    return { ok: false, reason: 'Empty page reference.' };
  }

  const trimmed = rawInput.trim();

  if (NUMERIC_ID_PATTERN.test(trimmed)) {
    return { ok: true, pageId: trimmed };
  }

  // Only treat strings containing URL schemes or path separators as URLs.
  let parsedUrl;
  try {
    if (allowRelative && trimmed.startsWith('/') && siteOrigin) {
      parsedUrl = new URL(trimmed, siteOrigin);
    } else {
      parsedUrl = new URL(trimmed);
    }
  } catch {
    return {
      ok: false,
      reason: 'Unrecognized Confluence page reference. Provide a numeric page ID, a /spaces/<KEY>/pages/<id>/<title> URL, or a viewpage.action?pageId=<id> URL.',
    };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, reason: 'Confluence page URL must use http or https.' };
  }

  // Enforce exact site origin when known (not Forge's API gateway); otherwise
  // require an Atlassian Cloud `.atlassian.net` host so external sites are rejected.
  const hasRealSiteOrigin = Boolean(
    siteOrigin && !/^https?:\/\/api\.atlassian\.com$/i.test(siteOrigin)
  );

  if (hasRealSiteOrigin) {
    if (parsedUrl.origin.toLowerCase() !== siteOrigin.toLowerCase()) {
      return {
        ok: false,
        reason: `URL host (${parsedUrl.origin}) does not match this Atlassian site (${siteOrigin}).`,
      };
    }
  } else if (!parsedUrl.hostname.toLowerCase().endsWith('.atlassian.net')) {
    return {
      ok: false,
      reason: `URL host (${parsedUrl.hostname}) does not end with .atlassian.net.`,
    };
  }

  // Shape 1: .../viewpage.action?pageId=<id>
  if (/\/viewpage\.action$/i.test(parsedUrl.pathname)) {
    const queryPageId = parsedUrl.searchParams.get('pageId')?.trim() || '';
    if (NUMERIC_ID_PATTERN.test(queryPageId)) {
      return { ok: true, pageId: queryPageId, url: parsedUrl.toString() };
    }
  }

  // Shape 2: .../spaces/<KEY>/pages/<id> or .../spaces/<KEY>/pages/<id>/<title>
  const spacesMatch = parsedUrl.pathname.match(/\/spaces\/([^/]+)\/pages\/(\d+)(?:\/|$)/i);
  if (spacesMatch && spacesMatch[2]) {
    const rawSpaceKey = decodeURIComponent(spacesMatch[1] || '');
    const spaceKey = SPACE_KEY_PATTERN.test(rawSpaceKey) ? rawSpaceKey : '';
    return { ok: true, pageId: spacesMatch[2], spaceKey, url: parsedUrl.toString() };
  }

  return {
    ok: false,
    reason: 'Unrecognized Confluence URL shape. Expected /spaces/<KEY>/pages/<id>/<title> or viewpage.action?pageId=<id>.',
  };
}

/**
 * Tokenizes text into search-ready terms while excluding pure numbers and
 * preserving alphanumeric codes and identifier signals (CamelCase, ALL-CAPS,
 * hyphen/underscore compounds).
 *
 * Pure 2-letter prose words ("to", "in", "of") and pure numbers ("100", "429")
 * are excluded, while alphanumeric codes like "v2" or "oauth2" are kept.
 *
 * @param {string} text - Raw text from issue summary or description.
 * @returns {Array<{ normalized: string, hasDigit: boolean, isIdentifierShape: boolean }>}
 */
function tokenizeForWeighting(text) {
  if (!text || typeof text !== 'string') {
    return [];
  }

  // Strip URLs so hostnames and query parameters do not become search terms.
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, ' ');
  const rawTokens = withoutUrls.match(/[A-Za-z0-9][A-Za-z0-9_-]*/g) || [];
  const results = [];

  for (const rawToken of rawTokens) {
    const normalized = rawToken.toLowerCase();

    // Exclude pure numbers from CQL search terms and precise-tier matching.
    if (NUMERIC_ID_PATTERN.test(normalized)) {
      continue;
    }

    const hasLetter = /[a-z]/.test(normalized);
    const hasDigit = /\d/.test(normalized);
    const isShortAlphanumericCode = hasLetter && hasDigit && normalized.length >= 2;

    // Keep 3+ char words containing letters, or 2+ char letter+digit codes like "v2".
    if (!hasLetter || (normalized.length < 3 && !isShortAlphanumericCode)) {
      continue;
    }
    if (STOP_WORDS.has(normalized)) {
      continue;
    }

    // Detect identifiers: hyphenated/underscored, CamelCase, or ALL-CAPS acronyms.
    const isIdentifierShape = /[_-]/.test(rawToken)
      || /[a-z][A-Z]/.test(rawToken)
      || (/^[A-Z]{2,}$/.test(rawToken) && rawToken.length >= 2);

    results.push({
      normalized,
      hasDigit,
      isIdentifierShape,
    });
  }

  return results;
}

/**
 * Extracts and weights key search terms from a Jira issue's summary and
 * description without hardcoding domain words.
 *
 * Alphanumeric identifiers, identifier-shaped terms, longer (rarer) words,
 * and summary terms score higher than short or repeatedly occurring prose words.
 *
 * @param {string} summary - Jira issue summary.
 * @param {string} descriptionText - Plain-text Jira issue description.
 * @returns {Array<string>} Up to `MAX_SEARCH_TERMS` weighted terms, highest first.
 */
export function extractSearchTerms(summary, descriptionText) {
  const termStats = new Map();

  const recordTokens = (tokens, inSummary) => {
    for (const token of tokens) {
      const existing = termStats.get(token.normalized);
      if (existing) {
        existing.count += 1;
        existing.inSummary = existing.inSummary || inSummary;
        existing.isIdentifierShape = existing.isIdentifierShape || token.isIdentifierShape;
      } else {
        termStats.set(token.normalized, {
          term: token.normalized,
          inSummary,
          hasDigit: token.hasDigit,
          isIdentifierShape: token.isIdentifierShape,
          count: 1,
        });
      }
    }
  };

  recordTokens(tokenizeForWeighting(summary), true);
  recordTokens(tokenizeForWeighting(descriptionText), false);

  const scored = [...termStats.values()].map((entry) => {
    let score = 0;

    if (entry.inSummary) {
      score += 4;
    }
    if (entry.hasDigit) {
      score += 3;
    }
    if (entry.isIdentifierShape) {
      score += 3;
    }

    // Longer words tend to be more specific/rarer than short general English words.
    if (entry.term.length >= 8) {
      score += 2;
    } else if (entry.term.length >= 6) {
      score += 1;
    }

    // Cap frequency contribution so a repeated generic noun doesn't bury rare terms.
    score += Math.min(entry.count, 3) * 0.5;

    return { ...entry, score };
  });

  scored.sort((a, b) => (
    b.score - a.score
    || Number(b.inSummary) - Number(a.inSummary)
    || b.term.length - a.term.length
  ));

  return scored.slice(0, MAX_SEARCH_TERMS).map((entry) => entry.term);
}

/**
 * Adds or merges a discovered page candidate into a de-duplicated Map keyed by page ID.
 *
 * @param {Map<string, object>} candidatesById - Accumulator map keyed by numeric page ID.
 * @param {object} entry - Candidate page metadata and source name.
 */
function addCandidate(candidatesById, entry) {
  const { pageId, source, sources, url = '', title = '', spaceHint = '' } = entry;
  if (!pageId) {
    return;
  }

  // Support both single `source` strings and merged `sources` arrays, ignoring empty values.
  const incomingSources = (Array.isArray(sources) ? sources : [source])
    .filter((value) => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.trim());

  const existing = candidatesById.get(pageId);
  if (existing) {
    for (const src of incomingSources) {
      if (!existing.sources.includes(src)) {
        existing.sources.push(src);
      }
    }
    if (!existing.url && url) {
      existing.url = url;
    }
    if (!existing.title && title) {
      existing.title = title;
    }
    if (!existing.spaceHint && spaceHint) {
      existing.spaceHint = spaceHint;
    }
    return;
  }

  candidatesById.set(pageId, {
    pageId,
    sources: [...new Set(incomingSources)],
    url,
    title,
    spaceHint,
  });
}

/**
 * Source 1: Finds Confluence page candidates from Jira issue remote links.
 * Non-Confluence links or links to other sites are ignored.
 *
 * @param {object} issue - Normalized issue context (`key`, `siteOrigin`).
 * @returns {Promise<{ candidates: Array<object>, note?: string }>} Remote link candidates.
 */
async function discoverFromRemoteLinks(issue) {
  try {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issue.key}/remotelink`
    );

    if (!response.ok) {
      console.log(`[findRelatedPages] Remote links fetch failed (${issue.key}, HTTP ${response.status})`);
      return { candidates: [], note: `Remote links unavailable (HTTP ${response.status}).` };
    }

    const remoteLinks = await response.json();
    if (!Array.isArray(remoteLinks)) {
      console.log(`[findRelatedPages] Remote links (${issue.key}): count=0`);
      return { candidates: [] };
    }

    const siteHost = issue.selfHost || 'none';
    console.log(`[findRelatedPages] Remote links (${issue.key}): count=${remoteLinks.length}`);

    const candidates = [];
    for (const link of remoteLinks) {
      const linkUrl = link?.object?.url;
      if (!linkUrl) {
        console.log(`[findRelatedPages] Remote link ignored: reason="Missing object.url", linkHost=none, siteHost=${siteHost}`);
        continue;
      }

      let linkHost = 'invalid-url';
      try {
        linkHost = new URL(linkUrl).host || 'none';
      } catch {
        linkHost = 'invalid-url';
      }

      const parsed = parseConfluencePageReference(linkUrl, { siteOrigin: issue.siteOrigin });
      if (parsed.ok) {
        console.log(`[findRelatedPages] Remote link accepted: pageId=${parsed.pageId}, linkHost=${linkHost}, siteHost=${siteHost}`);
        candidates.push({
          pageId: parsed.pageId,
          spaceKey: parsed.spaceKey || '',
          source: 'remote_link',
          url: parsed.url || linkUrl,
          title: link?.object?.title || '',
        });
      } else {
        console.log(`[findRelatedPages] Remote link ignored: reason="${parsed.reason}", linkHost=${linkHost}, siteHost=${siteHost}`);
      }
    }

    return { candidates };
  } catch (error) {
    console.log(`[findRelatedPages] Remote links fetch error (${issue.key}, ${error?.message || 'Unknown error'})`);
    return { candidates: [], note: 'Remote links lookup failed due to an API error.' };
  }
}

/**
 * Executes a single CQL search request and normalizes matching page candidates.
 *
 * @param {string} cql - Complete CQL query string.
 * @param {string} sourceTag - Label identifying which search tier produced the hit.
 * @param {object} issue - Issue context (`key`, `siteOrigin`).
 * @returns {Promise<{ candidates: Array<object>, errorNote?: string }>}
 */
async function runCqlQuery(cql, sourceTag, issue) {
  try {
    const response = await api.asUser().requestConfluence(
      route`/wiki/rest/api/search?cql=${cql}&limit=${MAX_CQL_RESULTS}`,
      { headers: { Accept: 'application/json' } }
    );

    if (!response.ok) {
      console.log(`[findRelatedPages] CQL ${sourceTag} failed (${issue.key}, HTTP ${response.status})`);
      return {
        candidates: [],
        errorNote: `Confluence CQL search unavailable (HTTP ${response.status}).`,
      };
    }

    const searchData = await response.json();
    const results = Array.isArray(searchData?.results) ? searchData.results : [];
    const base = searchData?._links?.base || '';

    const candidates = [];
    for (const result of results) {
      const contentId = result?.content?.id ? String(result.content.id) : '';
      const relativeUrl = result?.url || '';
      const parsedFromUrl = relativeUrl
        ? parseConfluencePageReference(relativeUrl, {
          siteOrigin: issue.siteOrigin,
          allowRelative: true,
        })
        : { ok: false };

      const pageId = NUMERIC_ID_PATTERN.test(contentId)
        ? contentId
        : (parsedFromUrl.ok ? parsedFromUrl.pageId : '');

      if (!pageId) {
        continue;
      }

      const fullUrl = parsedFromUrl.url || (base && relativeUrl ? `${base}${relativeUrl}` : '');
      candidates.push({
        pageId,
        source: sourceTag,
        url: fullUrl,
        title: result?.content?.title || result?.title || '',
        spaceHint: result?.resultGlobalContainer?.title || '',
      });
    }

    return { candidates };
  } catch (error) {
    console.log(`[findRelatedPages] CQL ${sourceTag} error (${issue.key}, ${error?.message || 'Unknown error'})`);
    return {
      candidates: [],
      errorNote: 'Confluence CQL search failed due to an API error.',
    };
  }
}

/**
 * Builds the optional CQL `space` filter clause from validated space keys.
 *
 * @param {Array<string>} spaceKeys - Validated Confluence space keys.
 * @returns {string} CQL prefix such as `space = "ENG" AND ` or empty string.
 */
function buildSpaceFilterClause(spaceKeys) {
  const validKeys = [...new Set(spaceKeys.filter((key) => SPACE_KEY_PATTERN.test(key)))];
  if (validKeys.length === 0) {
    return '';
  }
  if (validKeys.length === 1) {
    return `space = "${validKeys[0]}" AND `;
  }
  const quoted = validKeys.map((key) => `"${key}"`).join(', ');
  return `space IN (${quoted}) AND `;
}

/**
 * Runs the two-tier CQL search (precise AND over top terms first, then broad OR
 * over all extracted terms) optionally restricted to `spaceKeys`.
 *
 * @param {Array<string>} terms - Weighted search terms, highest ranked first.
 * @param {Array<string>} spaceKeys - Optional Confluence space keys to restrict to.
 * @param {object} issue - Issue context (`key`, `siteOrigin`).
 * @returns {Promise<{ candidates: Array<object>, notes: Array<string> }>}
 */
async function executeTieredCqlSearch(terms, spaceKeys, issue) {
  const spaceClause = buildSpaceFilterClause(spaceKeys);
  const notes = [];
  const mergedById = new Map();

  // Tier 1 (precise): require the top 2 terms together when 2+ terms exist.
  let preciseCount = 0;
  if (terms.length >= PRECISE_TERM_COUNT) {
    const preciseClauses = terms
      .slice(0, PRECISE_TERM_COUNT)
      .map((term) => `text ~ "${term}"`)
      .join(' AND ');
    const preciseCql = `${spaceClause}type = page AND (${preciseClauses})`;
    const preciseResult = await runCqlQuery(preciseCql, 'cql_precise', issue);
    preciseCount = preciseResult.candidates.length;
    for (const candidate of preciseResult.candidates) {
      addCandidate(mergedById, candidate);
    }
    if (preciseResult.errorNote) {
      notes.push(preciseResult.errorNote);
    }
  }

  // Tier 2 (broad): CQL-level OR grouped in parentheses across all extracted terms.
  const broadClauses = terms.map((term) => `text ~ "${term}"`).join(' OR ');
  const broadCql = `${spaceClause}type = page AND (${broadClauses})`;
  const broadResult = await runCqlQuery(broadCql, 'cql_broad', issue);
  for (const candidate of broadResult.candidates) {
    addCandidate(mergedById, candidate);
  }
  if (broadResult.errorNote && notes.length === 0) {
    notes.push(broadResult.errorNote);
  }

  console.log(
    `[findRelatedPages] CQL (${issue.key}, spaces=${spaceKeys.length > 0 ? spaceKeys.join(',') : 'all'}): `
    + `precise=${preciseCount}, broad=${broadResult.candidates.length}, merged=${mergedById.size}`
  );

  return { candidates: [...mergedById.values()], notes };
}

/**
 * Source 2: Searches Confluence using weighted terms extracted from the Jira
 * issue's summary and description. If remote-linked pages provide space hints,
 * searches those spaces first and falls back to all spaces only if none match.
 *
 * @param {object} issue - Normalized issue context (`key`, `summary`, `descriptionText`, `siteOrigin`).
 * @param {Array<string>} spaceHints - Space keys inferred from Confluence remote links.
 * @returns {Promise<{ candidates: Array<object>, terms: Array<string>, usedSpaceHints: Array<string>, note?: string }>}
 */
async function discoverFromCqlSearch(issue, spaceHints = []) {
  const terms = extractSearchTerms(issue.summary, issue.descriptionText);
  if (terms.length === 0) {
    return {
      candidates: [],
      terms: [],
      usedSpaceHints: [],
      note: 'No searchable terms extracted from the issue.',
    };
  }

  if (spaceHints.length > 0) {
    const spaceRestricted = await executeTieredCqlSearch(terms, spaceHints, issue);
    if (spaceRestricted.candidates.length > 0) {
      return {
        candidates: spaceRestricted.candidates,
        terms,
        usedSpaceHints: spaceHints,
        note: spaceRestricted.notes[0],
      };
    }
    console.log(`[findRelatedPages] Space-restricted search (${spaceHints.join(',')}) returned 0 results; falling back to all spaces`);
  }

  const siteWide = await executeTieredCqlSearch(terms, [], issue);
  return {
    candidates: siteWide.candidates,
    terms,
    usedSpaceHints: [],
    note: siteWide.notes[0],
  };
}

/**
 * Discovers and de-duplicates candidate Confluence pages for a Jira issue.
 *
 * Additional discovery sources (such as Teamwork Graph) can be added inside
 * this single function later without changing the rest of the action flow.
 *
 * @param {object} issue - Issue details and optional user-supplied page reference.
 * @param {string} issue.key - Validated Jira issue key.
 * @param {string} issue.summary - Jira issue summary.
 * @param {string} issue.descriptionText - Plain-text Jira issue description.
 * @param {string} issue.siteOrigin - Atlassian site origin (e.g. `https://site.atlassian.net`).
 * @param {{ pageId: string, spaceKey?: string, url?: string }|null} [issue.userPage] - Parsed optional user page.
 * @returns {Promise<{ candidates: Array<object>, searchTerms: Array<string>, usedSpaceHints: Array<string>, notes: Array<string>, prefetchedPages: Map<string, object> }>}
 */
async function discoverPages(issue) {
  const candidatesById = new Map();
  const notes = [];
  const prefetchedPages = new Map();

  // Source 3 (optional user-supplied page) is placed first so direct user input
  // is never displaced when capping total pages.
  if (issue.userPage) {
    addCandidate(candidatesById, {
      pageId: issue.userPage.pageId,
      source: 'user_input',
      url: issue.userPage.url || '',
    });
  }

  // Run Source 1 (remote links) first so any Confluence space keys can guide CQL search.
  const remoteResult = await discoverFromRemoteLinks(issue);
  for (const candidate of remoteResult.candidates) {
    addCandidate(candidatesById, candidate);
  }
  if (remoteResult.note) {
    notes.push(remoteResult.note);
  }

  // Collect space keys from remote-link URLs; if a remote link used `viewpage.action`
  // (no space key in the URL), fetch that page once and cache it to resolve its space key.
  const spaceHints = [];
  for (const candidate of remoteResult.candidates) {
    if (candidate.spaceKey && !spaceHints.includes(candidate.spaceKey)) {
      spaceHints.push(candidate.spaceKey);
    }
  }

  if (spaceHints.length === 0 && remoteResult.candidates.length > 0) {
    const firstRemote = remoteResult.candidates[0];
    const fetched = await fetchConfluencePage(firstRemote, issue.siteOrigin);
    prefetchedPages.set(firstRemote.pageId, fetched);
    if (fetched.ok && fetched.spaceKey && SPACE_KEY_PATTERN.test(fetched.spaceKey)) {
      spaceHints.push(fetched.spaceKey);
    }
  }

  // Run Source 2 (two-tier CQL search) and, when a space hint exists, also sweep
  // the most recently modified pages of that space.
  const spaceSweepPromise = spaceHints.length > 0
    ? (() => {
        const validHints = [...new Set(spaceHints.filter((key) => SPACE_KEY_PATTERN.test(key)))];
        if (validHints.length === 0) {
          return Promise.resolve({ candidates: [] });
        }
        const spaceExpr = validHints.length === 1
          ? `space = "${validHints[0]}"`
          : `space IN (${validHints.map((k) => `"${k}"`).join(', ')})`;
        const sweepCql = `${spaceExpr} AND type = page ORDER BY lastmodified DESC`;
        return runCqlQuery(sweepCql, 'space_sweep', issue);
      })()
    : Promise.resolve({ candidates: [] });

  const [cqlResult, sweepResult] = await Promise.all([
    discoverFromCqlSearch(issue, spaceHints),
    spaceSweepPromise,
  ]);

  for (const candidate of sweepResult.candidates) {
    addCandidate(candidatesById, candidate);
  }
  if (sweepResult.errorNote) {
    notes.push(sweepResult.errorNote);
  }

  for (const candidate of cqlResult.candidates) {
    addCandidate(candidatesById, candidate);
  }
  if (cqlResult.note) {
    notes.push(cqlResult.note);
  }

  // Sort candidates so user_input, remote_link, space_sweep, and cql_precise
  // precede cql_broad before applying the fetch cap.
  const getCandidatePriority = (candidate) => Math.min(
    ...candidate.sources.map((src) => SOURCE_PRIORITY[src] ?? 99)
  );

  const selectedCandidates = [...candidatesById.values()]
    .sort((a, b) => getCandidatePriority(a) - getCandidatePriority(b))
    .slice(0, MAX_PAGES_TO_FETCH);

  console.log(
    `[findRelatedPages] Discovery (${issue.key}): `
    + `remote_link=${remoteResult.candidates.length}, `
    + `space_sweep=${sweepResult.candidates.length}, `
    + `cql=${cqlResult.candidates.length}, `
    + `user_input=${issue.userPage ? 1 : 0}, `
    + `unique=${candidatesById.size}`
  );
  console.log(
    `[findRelatedPages] Candidates (${issue.key}): `
    + `${selectedCandidates.map((c) => `${c.pageId}[${c.sources.join('+')}]`).join(', ')}`
  );

  return {
    candidates: selectedCandidates,
    searchTerms: cqlResult.terms,
    usedSpaceHints: cqlResult.usedSpaceHints,
    notes,
    prefetchedPages,
  };
}

/**
 * Extracts a Confluence space label from `_links.webui`, candidate `spaceHint`,
 * or falls back to `spaceId`.
 *
 * @param {object} pageData - Response JSON from Confluence REST API v2.
 * @param {string} [spaceHint] - Optional space title from CQL search results.
 * @returns {string} Compact space identifier.
 */
function resolveSpaceLabel(pageData, spaceHint) {
  const webui = pageData?._links?.webui || '';
  const spaceKeyMatch = webui.match(/\/spaces\/([^/]+)\//i);
  const spaceKey = spaceKeyMatch ? spaceKeyMatch[1] : '';

  if (spaceHint && spaceKey) {
    return `${spaceHint} (${spaceKey})`;
  }
  if (spaceKey) {
    return spaceKey;
  }
  if (spaceHint) {
    return spaceHint;
  }
  return pageData?.spaceId ? `spaceId:${pageData.spaceId}` : 'Unknown';
}

/**
 * Builds the canonical URL for a Confluence page returned by REST API v2.
 *
 * @param {object} pageData - Response JSON from Confluence REST API v2.
 * @param {string} siteOrigin - Atlassian site origin.
 * @param {string} [fallbackUrl] - Candidate URL if `_links` are incomplete.
 * @returns {string} Full URL to the Confluence page.
 */
function buildPageUrl(pageData, siteOrigin, fallbackUrl) {
  const base = pageData?._links?.base || (siteOrigin ? `${siteOrigin}/wiki` : '');
  const webui = pageData?._links?.webui || '';
  if (base && webui) {
    return `${base.replace(/\/$/, '')}${webui}`;
  }
  return fallbackUrl || '';
}

/**
 * Fetches a single Confluence page via REST API v2 in `atlas_doc_format` and
 * converts its body with `adfToPlainText`. Never throws so one failing page
 * cannot break the remaining pages.
 *
 * @param {object} candidate - Candidate metadata (`pageId`, `sources`, `url`, `spaceHint`).
 * @param {string} siteOrigin - Atlassian site origin.
 * @returns {Promise<{ ok: boolean, page?: object, error?: string }>} Per-page fetch result.
 */
async function fetchConfluencePage(candidate, siteOrigin) {
  const { pageId, url, spaceHint } = candidate;
  const sources = Array.isArray(candidate.sources)
    ? candidate.sources
    : [candidate.source || 'unknown'];

  try {
    const response = await api.asUser().requestConfluence(
      route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`,
      { headers: { Accept: 'application/json' } }
    );

    if (response.status === 404) {
      console.log(`[findRelatedPages] Page ${pageId}: not_found`);
      return {
        ok: false,
        pageId,
        sources,
        error: `Page ${pageId} was not found or may have been deleted.`,
      };
    }

    if (response.status === 401 || response.status === 403) {
      console.log(`[findRelatedPages] Page ${pageId}: no_permission (HTTP ${response.status})`);
      return {
        ok: false,
        pageId,
        sources,
        error: `You do not have permission to view Confluence page ${pageId}.`,
      };
    }

    if (!response.ok) {
      console.log(`[findRelatedPages] Page ${pageId}: api_error (HTTP ${response.status})`);
      return {
        ok: false,
        pageId,
        sources,
        error: `Failed to fetch Confluence page ${pageId} (Confluence returned HTTP ${response.status}).`,
      };
    }

    const pageData = await response.json();

    if (pageData?.status === 'trashed' || pageData?.status === 'deleted') {
      console.log(`[findRelatedPages] Page ${pageId}: deleted_or_trashed`);
      return {
        ok: false,
        pageId,
        sources,
        error: `Page ${pageId} ("${pageData.title || 'Untitled'}") is deleted/trashed.`,
      };
    }

    const adfValue = pageData?.body?.atlas_doc_format?.value;
    const plainText = adfToPlainText(adfValue, { maxLength: MAX_PAGE_TEXT_LENGTH })
      || 'No page content.';

    const lastUpdated = typeof pageData?.version?.createdAt === 'string'
      ? pageData.version.createdAt.slice(0, 10)
      : 'unknown';
    const webuiSpaceMatch = (pageData?._links?.webui || '').match(/\/spaces\/([^/]+)\//i);
    const spaceKey = webuiSpaceMatch ? webuiSpaceMatch[1] : '';

    console.log(`[findRelatedPages] Page ${pageId}: success`);

    return {
      ok: true,
      spaceKey,
      page: {
        pageId: String(pageData?.id || pageId),
        title: pageData?.title || candidate.title || 'Untitled page',
        url: buildPageUrl(pageData, siteOrigin, url),
        space: resolveSpaceLabel(pageData, spaceHint),
        lastUpdated,
        sources: sources.join(', '),
        content: plainText,
      },
    };
  } catch (error) {
    console.log(`[findRelatedPages] Page ${pageId}: api_error (${error?.message || 'Unknown error'})`);
    return {
      ok: false,
      pageId,
      sources,
      error: `Unable to fetch Confluence page ${pageId} due to an API error: ${error?.message || 'Unknown error'}.`,
    };
  }
}

/**
 * Shared pipeline that validates inputs, reads the Jira issue summary/description,
 * discovers related Confluence candidates, and fetches their metadata and plain-text
 * content as the invoking user.
 *
 * Reused by both the `find_related_pages` Rovo action and the Jira issue panel resolver.
 *
 * @param {string} rawIssueKey - Jira issue key from the caller or extension context.
 * @param {string} [rawPageUrlOrId=''] - Optional Confluence page URL or numeric ID.
 * @returns {Promise<object>} Structured lookup result (`ok`, `issueKey`, `pages`, `failed`, `error`, etc.).
 */
export async function fetchRelatedPagesForIssue(rawIssueKey, rawPageUrlOrId = '') {
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  const isValidKey = Boolean(issueKey && ISSUE_KEY_PATTERN.test(issueKey));
  const trimmedPageUrlOrId = typeof rawPageUrlOrId === 'string' ? rawPageUrlOrId.trim() : '';

  console.log(
    `[findRelatedPages] Start: issueKey=${isValidKey ? issueKey : 'invalid-format'}, `
    + `hasOptionalPage=${Boolean(trimmedPageUrlOrId)}`
  );

  if (!isValidKey) {
    console.log('[findRelatedPages] Outcome: invalid_key');
    return {
      ok: false,
      outcome: 'invalid_key',
      error: `Invalid Jira issue key "${String(rawIssueKey)}". Provide an issue key made of the project letters, a hyphen, and a number.`,
    };
  }

  // Validate the optional user-supplied URL/ID shape early before making extra calls.
  let preParsedUserPage = null;
  if (trimmedPageUrlOrId) {
    const initialParse = parseConfluencePageReference(trimmedPageUrlOrId);
    if (!initialParse.ok) {
      console.log(`[findRelatedPages] Outcome: invalid_page_input (${initialParse.reason})`);
      return {
        ok: false,
        outcome: 'invalid_page_input',
        error: `Invalid Confluence page URL or ID: ${initialParse.reason} Stop and report this error to the user. Do not retry find_related_pages without pageUrlOrId.`,
      };
    }
    preParsedUserPage = initialParse;
  }

  // Fetch the Jira issue's summary, description, and `self` URL (to verify this site's origin).
  let issueData;
  try {
    const issueResponse = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}?fields=summary,description`
    );

    if (issueResponse.status === 404) {
      console.log(`[findRelatedPages] Outcome: issue_not_found (${issueKey})`);
      return {
        ok: false,
        outcome: 'issue_not_found',
        error: `Issue ${issueKey} was not found, or you do not have permission to view it.`,
      };
    }
    if (issueResponse.status === 401 || issueResponse.status === 403) {
      console.log(`[findRelatedPages] Outcome: issue_no_permission (${issueKey}, HTTP ${issueResponse.status})`);
      return {
        ok: false,
        outcome: 'issue_no_permission',
        error: `You do not have permission to view Jira issue ${issueKey}.`,
      };
    }
    if (!issueResponse.ok) {
      console.log(`[findRelatedPages] Outcome: issue_api_error (${issueKey}, HTTP ${issueResponse.status})`);
      return {
        ok: false,
        outcome: 'issue_api_error',
        error: `Failed to fetch Jira issue ${issueKey} (Jira returned HTTP ${issueResponse.status}).`,
      };
    }

    issueData = await issueResponse.json();
  } catch (error) {
    console.log(`[findRelatedPages] Outcome: issue_api_error (${issueKey}, ${error?.message || 'Unknown error'})`);
    return {
      ok: false,
      outcome: 'issue_api_error',
      error: `Unable to fetch Jira issue ${issueKey} due to an API error: ${error?.message || 'Unknown error'}.`,
    };
  }

  // Forge's requestJira responses use `https://api.atlassian.com/ex/jira/<cloudId>/...`
  // as `issue.self`, which is the API gateway host rather than the customer's site host.
  let selfOrigin = '';
  let selfHost = 'none';
  try {
    if (issueData?.self) {
      const parsedSelf = new URL(issueData.self);
      selfOrigin = parsedSelf.origin;
      selfHost = parsedSelf.host || 'none';
    }
  } catch {
    selfOrigin = '';
    selfHost = 'none';
  }

  const isGatewayOrigin = /^https?:\/\/api\.atlassian\.com$/i.test(selfOrigin);
  const siteOrigin = isGatewayOrigin ? '' : selfOrigin;

  // Re-check any user-supplied URL against the site origin only if it is not the gateway.
  if (trimmedPageUrlOrId && siteOrigin) {
    const siteChecked = parseConfluencePageReference(trimmedPageUrlOrId, { siteOrigin });
    if (!siteChecked.ok) {
      console.log('[findRelatedPages] Outcome: invalid_page_input (wrong site)');
      return {
        ok: false,
        outcome: 'invalid_page_input',
        error: `Invalid Confluence page URL: ${siteChecked.reason} Stop and report this error to the user. Do not retry find_related_pages without pageUrlOrId.`,
      };
    }
    preParsedUserPage = siteChecked;
  }

  const summary = issueData?.fields?.summary || '';
  const descriptionText = adfToPlainText(issueData?.fields?.description);

  const discovery = await discoverPages({
    key: issueData?.key || issueKey,
    summary,
    descriptionText,
    siteOrigin,
    selfHost,
    userPage: preParsedUserPage,
  });

  if (discovery.candidates.length === 0) {
    console.log(`[findRelatedPages] Outcome: zero_results (${issueKey})`);
    return {
      ok: true,
      issueKey,
      summary,
      pages: [],
      failed: [],
      totalCandidates: 0,
      searchTerms: discovery.searchTerms,
      usedSpaceHints: discovery.usedSpaceHints,
      notes: discovery.notes,
    };
  }

  // Fetch all candidate pages concurrently, reusing any page already fetched
  // while resolving a `viewpage.action` space hint.
  const pageResults = await Promise.all(
    discovery.candidates.map((candidate) => {
      const cached = discovery.prefetchedPages.get(candidate.pageId);
      if (cached) {
        if (cached.ok) {
          return {
            ...cached,
            page: { ...cached.page, sources: candidate.sources.join(', ') },
          };
        }
        return { ...cached, sources: candidate.sources };
      }
      return fetchConfluencePage(candidate, siteOrigin);
    })
  );

  const succeeded = pageResults.filter((r) => r.ok).map((r) => r.page);
  const failed = pageResults.filter((r) => !r.ok);

  if (succeeded.length === 0) {
    console.log(`[findRelatedPages] Outcome: all_failed (${issueKey}, failed=${failed.length})`);
  } else if (failed.length > 0) {
    console.log(`[findRelatedPages] Outcome: partial_success (${issueKey}, ok=${succeeded.length}, failed=${failed.length})`);
  } else {
    console.log(`[findRelatedPages] Outcome: success (${issueKey}, count=${succeeded.length})`);
  }

  return {
    ok: true,
    issueKey,
    summary,
    pages: succeeded,
    failed,
    totalCandidates: discovery.candidates.length,
    searchTerms: discovery.searchTerms,
    usedSpaceHints: discovery.usedSpaceHints,
    notes: discovery.notes,
  };
}

/**
 * Forge Rovo action handler for `find_related_pages`.
 *
 * @param {object} payload - Action inputs (`issueKey`, optional `pageUrlOrId`, and `context`).
 * @returns {Promise<string>} Compact plain-text list of related Confluence pages and content.
 */
export async function findRelatedPages(payload) {
  const rawIssueKey = payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '';
  const rawPageUrlOrId = payload?.pageUrlOrId ?? '';
  const result = await fetchRelatedPagesForIssue(rawIssueKey, rawPageUrlOrId);

  if (!result.ok) {
    return result.error;
  }

  if (result.totalCandidates === 0) {
    const notesLine = result.notes.length > 0 ? ` Notes: ${result.notes.join(' ')}` : '';
    return `No related Confluence pages were found for ${result.issueKey}.${notesLine}`;
  }

  const lines = [
    `Related Confluence pages for ${result.issueKey} (showing ${result.pages.length} of ${result.totalCandidates} candidate(s)):`,
  ];

  if (result.usedSpaceHints.length > 0) {
    lines.push(`Space Filter Applied: ${result.usedSpaceHints.join(', ')}`);
  }

  if (result.searchTerms.length > 0) {
    lines.push(`CQL Search Terms Used: ${result.searchTerms.join(', ')}`);
  }

  if (result.notes.length > 0) {
    lines.push(`Discovery Notes: ${result.notes.join(' | ')}`);
  }

  for (const page of result.pages) {
    lines.push(
      '',
      `--- Page ${page.pageId} ---`,
      `Page ID: ${page.pageId}`,
      `Title: ${page.title}`,
      `URL: ${page.url || 'Unavailable'}`,
      page.url ? `Link: [${page.title}](${page.url})` : 'Link: Unavailable',
      `Space: ${page.space}`,
      `Last Updated: ${page.lastUpdated}`,
      `Found Via: ${page.sources}`,
      'Content:',
      page.content
    );
  }

  if (result.failed.length > 0) {
    lines.push('', 'Failed Pages:');
    for (const failure of result.failed) {
      lines.push(`- Page ${failure.pageId} (via ${failure.sources.join(', ')}): ${failure.error}`);
    }
  }

  return lines.join('\n');
}
