/**
 * Rovo action handler for `post_comment`.
 *
 * Posts a Confluence footer comment on a page ONLY through a server-enforced
 * two-phase confirmation flow:
 *   1. Without `confirmationToken`: verifies page access and that `pageTitle`
 *      matches the real Confluence page title (trimmed, case-insensitive),
 *      hashes (accountId, pageId, pageTitle, commentBody), stores
 *      `{ hash, expiresAt }` in Forge KVS with a 10-minute TTL, and returns a
 *      preview + token without writing anything.
 *   2. With `confirmationToken`: loads the KVS record, checks expiration and
 *      hash equality against the invoking user's `accountId`, `pageId`,
 *      `pageTitle`, and `commentBody`, deletes the token (single-use), converts
 *      the plain text safely to ADF JSON, and creates the footer comment via `.asUser()`.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

const NUMERIC_ID_PATTERN = /^\d+$/;
const TOKEN_PATTERN = /^[a-f0-9]{48}$/i;
const MAX_COMMENT_LENGTH = 2000;
const CONFIRMATION_TTL_MINUTES = 10;
const CONFIRMATION_TTL_MS = CONFIRMATION_TTL_MINUTES * 60 * 1000;
const KVS_KEY_PREFIX = 'post-comment-confirm:';

/**
 * Extracts the invoking user's Atlassian accountId from the Forge `context`.
 * Checks both `context.principal.accountId` (newer Forge runtime schema) and
 * `context.accountId` / `context.actorAccountId` for compatibility.
 *
 * @param {object} context - Forge function runtime context.
 * @returns {string} Account ID or empty string if unavailable.
 */
function getInvokingAccountId(context) {
  const candidates = [
    context?.principal?.accountId,
    context?.accountId,
    context?.actorAccountId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return '';
}

/**
 * Computes a deterministic SHA-256 hex digest binding the invoking user,
 * target page ID, normalized page title, and exact comment text together.
 *
 * @param {string} accountId - Invoking user's Atlassian accountId.
 * @param {string} pageId - Numeric Confluence page ID.
 * @param {string} pageTitle - Trimmed Confluence page title.
 * @param {string} commentBody - Normalized plain-text comment body.
 * @returns {string} 64-character lowercase hex SHA-256 digest.
 */
function computePayloadHash(accountId, pageId, pageTitle, commentBody) {
  // JSON.stringify prevents boundary collisions between fields; lowercasing the
  // title aligns with the trimmed, case-insensitive title verification.
  const serialized = JSON.stringify([accountId, pageId, pageTitle.toLowerCase(), commentBody]);
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

/**
 * Compares two hex digests in constant time.
 *
 * @param {string} expectedHex - Stored hex SHA-256 digest.
 * @param {string} actualHex - Recomputed hex SHA-256 digest.
 * @returns {boolean} True when both digests match.
 */
function hashesMatch(expectedHex, actualHex) {
  if (typeof expectedHex !== 'string' || typeof actualHex !== 'string') {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const actualBuf = Buffer.from(actualHex, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Safely converts plain text into an Atlassian Document Format (ADF) document.
 *
 * Because ADF stores text inside JSON string nodes (`type: "text"`), HTML tags
 * or scripts in the comment are never interpreted as markup.
 *
 * @param {string} plainText - Normalized plain-text comment.
 * @returns {object} Valid ADF document object (`type: "doc", version: 1`).
 */
export function plainTextToAdf(plainText) {
  const paragraphs = plainText.split(/\r?\n\s*\r?\n/);
  const content = [];

  for (const rawParagraph of paragraphs) {
    const trimmedParagraph = rawParagraph.trim();
    if (!trimmedParagraph) {
      continue;
    }

    const lines = trimmedParagraph.split(/\r?\n/);
    const inlineNodes = [];

    lines.forEach((line, index) => {
      if (index > 0) {
        inlineNodes.push({ type: 'hardBreak' });
      }
      if (line.length > 0) {
        inlineNodes.push({ type: 'text', text: line });
      }
    });

    if (inlineNodes.length > 0) {
      content.push({
        type: 'paragraph',
        content: inlineNodes,
      });
    }
  }

  return {
    type: 'doc',
    version: 1,
    content,
  };
}

/**
 * Fetches basic page metadata via Confluence REST API v2 as the invoking user
 * to verify visibility and retrieve the exact page title before confirming.
 *
 * @param {string} pageId - Numeric Confluence page ID.
 * @returns {Promise<{ ok: boolean, title?: string, error?: string }>}
 */
async function verifyConfluencePage(pageId, apiClient = api) {
  try {
    const response = await apiClient.asUser().requestConfluence(
      route`/wiki/api/v2/pages/${pageId}`,
      { headers: { Accept: 'application/json' } }
    );

    if (response.status === 404) {
      console.log(`[postComment] Page check failed: not_found (pageId=${pageId})`);
      return { ok: false, error: `Confluence page ${pageId} was not found or may have been deleted.` };
    }

    if (response.status === 401 || response.status === 403) {
      console.log(`[postComment] Page check failed: no_permission (pageId=${pageId}, HTTP ${response.status})`);
      return { ok: false, error: `You do not have permission to view Confluence page ${pageId}.` };
    }

    if (!response.ok) {
      console.log(`[postComment] Page check failed: api_error (pageId=${pageId}, HTTP ${response.status})`);
      return { ok: false, error: `Failed to verify Confluence page ${pageId} (Confluence returned HTTP ${response.status}).` };
    }

    const pageData = await response.json();
    if (pageData?.status === 'trashed' || pageData?.status === 'deleted') {
      console.log(`[postComment] Page check failed: deleted_or_trashed (pageId=${pageId})`);
      return { ok: false, error: `Confluence page ${pageId} ("${pageData.title || 'Untitled'}") is deleted or in the trash.` };
    }

    return {
      ok: true,
      title: pageData?.title || 'Untitled page',
    };
  } catch (error) {
    console.log(`[postComment] Page check failed: api_error (pageId=${pageId}, ${error?.message || 'Unknown error'})`);
    return {
      ok: false,
      error: `Unable to verify Confluence page ${pageId} due to an API error: ${error?.message || 'Unknown error'}.`,
    };
  }
}

/**
 * Forge Rovo action handler for `post_comment`.
 *
 * @param {object} payload - Action inputs (`pageId`, `pageTitle`, `commentBody`, optional `confirmationToken`).
 * @param {object} context - Forge execution context containing invoking user's `accountId`.
 * @param {object} [deps] - Optional dependency overrides for unit testing.
 * @returns {Promise<string>} Preview/token response (phase 1) or post result/error (phase 2).
 */
export async function postComment(payload, context, deps = {}) {
  const { apiClient = api, kvsClient = kvs, now = Date.now } = deps;
  const pageId = typeof payload?.pageId === 'string' ? payload.pageId.trim() : '';
  const pageTitle = typeof payload?.pageTitle === 'string' ? payload.pageTitle.trim() : '';
  const commentBody = typeof payload?.commentBody === 'string' ? payload.commentBody.trim() : '';
  const confirmationToken = typeof payload?.confirmationToken === 'string'
    ? payload.confirmationToken.trim()
    : '';

  if (!NUMERIC_ID_PATTERN.test(pageId)) {
    console.log('[postComment] Outcome: invalid_page_id');
    return `Invalid Confluence page ID "${String(payload?.pageId ?? '')}". Expected a numeric page ID.`;
  }

  if (!pageTitle) {
    console.log(`[postComment] Outcome: empty_page_title (pageId=${pageId})`);
    return 'Page title is required. Pass the exact page title returned by find_related_pages.';
  }

  if (!commentBody) {
    console.log(`[postComment] Outcome: empty_comment (pageId=${pageId})`);
    return 'Comment body cannot be empty. Provide the exact plain-text comment to post.';
  }

  if (commentBody.length > MAX_COMMENT_LENGTH) {
    console.log(`[postComment] Outcome: comment_too_long (pageId=${pageId}, length=${commentBody.length})`);
    return `Comment is too long (${commentBody.length} characters). Maximum allowed length is ${MAX_COMMENT_LENGTH} characters.`;
  }

  const accountId = getInvokingAccountId(context);
  if (!accountId) {
    console.log(`[postComment] Outcome: missing_account_id (pageId=${pageId})`);
    return 'Unable to verify the invoking user from Forge context; cannot prepare or post a comment.';
  }

  const payloadHash = computePayloadHash(accountId, pageId, pageTitle, commentBody);

  // Phase 1: No confirmation token provided -> verify page & title, store hash + TTL, return preview.
  if (!confirmationToken) {
    const pageCheck = await verifyConfluencePage(pageId, apiClient);
    if (!pageCheck.ok) {
      return pageCheck.error;
    }

    const realTitle = (pageCheck.title || '').trim();
    if (realTitle.toLowerCase() !== pageTitle.toLowerCase()) {
      console.log(`[postComment] Outcome: page_title_mismatch (pageId=${pageId})`);
      return `Page title mismatch for page ${pageId}: the real page title is "${realTitle}", not "${pageTitle}". Nothing was stored or posted.`;
    }

    const token = randomBytes(24).toString('hex');
    const expiresAt = now() + CONFIRMATION_TTL_MS;
    const kvsKey = `${KVS_KEY_PREFIX}${token}`;

    try {
      await kvsClient.set(
        kvsKey,
        { hash: payloadHash, expiresAt },
        { ttl: { unit: 'MINUTES', value: CONFIRMATION_TTL_MINUTES } }
      );
    } catch (error) {
      console.log(`[postComment] Outcome: kvs_write_error (pageId=${pageId}, ${error?.message || 'Unknown error'})`);
      return 'Unable to store confirmation token due to a storage error. Nothing was posted.';
    }

    console.log(`[postComment] Outcome: phase1_preview_created (pageId=${pageId})`);

    return [
      'Confirmation required — NOTHING has been posted yet.',
      '',
      `Page Title: ${realTitle}`,
      `Page ID: ${pageId}`,
      `Confirmation Token: ${token}`,
      `Expires In: ${CONFIRMATION_TTL_MINUTES} minutes`,
      'Exact Comment Text:',
      commentBody,
      '',
      'Show the exact page title, Page ID, and exact comment text above to the user and ask for explicit confirmation. Only after the user says yes, call post_comment again with this identical pageId, pageTitle, commentBody, and confirmationToken.',
    ].join('\n');
  }

  // Phase 2: Confirmation token provided -> validate format, expiry, and hash before posting.
  if (!TOKEN_PATTERN.test(confirmationToken)) {
    console.log(`[postComment] Outcome: phase2_invalid_token_format (pageId=${pageId})`);
    return 'Invalid confirmation token format. Request a new preview without a token and confirm again.';
  }

  const kvsKey = `${KVS_KEY_PREFIX}${confirmationToken}`;
  let storedRecord;
  try {
    storedRecord = await kvsClient.get(kvsKey);
  } catch (error) {
    console.log(`[postComment] Outcome: kvs_read_error (pageId=${pageId}, ${error?.message || 'Unknown error'})`);
    return 'Unable to verify confirmation token due to a storage error. Nothing was posted.';
  }

  if (!storedRecord || typeof storedRecord !== 'object') {
    console.log(`[postComment] Outcome: phase2_token_missing (pageId=${pageId})`);
    return 'Confirmation token was not found or has already been used. Nothing was posted. Request a fresh confirmation preview first.';
  }

  // Forge KVS TTL deletion is asynchronous (up to 48 hours), so always check `expiresAt` explicitly.
  if (typeof storedRecord.expiresAt !== 'number' || now() > storedRecord.expiresAt) {
    try {
      await kvsClient.delete(kvsKey);
    } catch {
      // Best-effort cleanup of expired token.
    }
    console.log(`[postComment] Outcome: phase2_token_expired (pageId=${pageId})`);
    return 'Confirmation token has expired. Nothing was posted. Request a fresh confirmation preview first.';
  }

  if (!hashesMatch(storedRecord.hash, payloadHash)) {
    console.log(`[postComment] Outcome: phase2_hash_mismatch (pageId=${pageId})`);
    return 'Confirmation failed because the page ID, page title, comment text, or user does not match the approved preview. Nothing was posted.';
  }

  // Consume the single-use token before performing the write operation.
  try {
    await kvsClient.delete(kvsKey);
  } catch (error) {
    console.log(`[postComment] Outcome: kvs_delete_error (pageId=${pageId}, ${error?.message || 'Unknown error'})`);
    return 'Unable to consume confirmation token safely. Nothing was posted.';
  }

  // Convert plain text to ADF JSON (`representation: "atlas_doc_format"`) so no HTML is interpreted.
  const adfDocument = plainTextToAdf(commentBody);
  const requestBody = {
    pageId,
    body: {
      representation: 'atlas_doc_format',
      value: JSON.stringify(adfDocument),
    },
  };

  try {
    const response = await apiClient.asUser().requestConfluence(
      route`/wiki/api/v2/footer-comments`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      }
    );

    if (response.status === 404) {
      console.log(`[postComment] Outcome: phase2_not_found (pageId=${pageId})`);
      return `Confluence page ${pageId} was not found or was deleted before the comment could be posted.`;
    }

    if (response.status === 401 || response.status === 403) {
      console.log(`[postComment] Outcome: phase2_no_permission (pageId=${pageId}, HTTP ${response.status})`);
      return `You do not have permission to post comments on Confluence page ${pageId}.`;
    }

    if (!response.ok) {
      console.log(`[postComment] Outcome: phase2_api_error (pageId=${pageId}, HTTP ${response.status})`);
      return `Failed to post comment on Confluence page ${pageId} (Confluence returned HTTP ${response.status}).`;
    }

    const created = await response.json();
    const commentId = created?.id ? String(created.id) : 'unknown';
    const base = created?._links?.base || '';
    const webui = created?._links?.webui || '';
    const commentUrl = base && webui ? `${base.replace(/\/$/, '')}${webui}` : '';

    console.log(`[postComment] Outcome: phase2_posted (pageId=${pageId}, commentId=${commentId})`);

    const lines = [
      `Comment posted successfully on Confluence page ${pageId}.`,
      `Comment ID: ${commentId}`,
    ];
    if (commentUrl) {
      lines.push(`Comment URL: ${commentUrl}`);
    }
    return lines.join('\n');
  } catch (error) {
    console.log(`[postComment] Outcome: phase2_api_error (pageId=${pageId}, ${error?.message || 'Unknown error'})`);
    return `Unable to post comment on Confluence page ${pageId} due to an API error: ${error?.message || 'Unknown error'}.`;
  }
}
