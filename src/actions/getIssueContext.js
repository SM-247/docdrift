/**
 * Rovo action handler for `get_issue_context`.
 *
 * Reads a Jira Cloud issue (summary, status, description, recent comments,
 * linked issues, remote links, and recent changelog entries) using the
 * invoking user's permissions (`api.asUser()`) and returns compact plain text
 * for the Doc Drift Rovo agent to reason over.
 */

import api, { route } from '@forge/api';
import { adfToPlainText } from '../utils/adfToPlainText.js';

// Standard Jira issue key pattern: project letters, a hyphen, and a number.
const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*-\d+$/;

const MAX_COMMENTS = 5;
const MAX_COMMENT_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 2500;
const MAX_CHANGELOG_ENTRIES = 10;
const MAX_CHANGELOG_VALUE_LENGTH = 150;

/**
 * Truncates a string cleanly to keep the action output compact for the agent.
 *
 * @param {string} text - Input string to check.
 * @param {number} maxLength - Maximum allowed characters.
 * @returns {string} Original or truncated string.
 */
function truncateText(text, maxLength) {
  if (!text || text.length <= maxLength) {
    return text || '';
  }
  return `${text.slice(0, maxLength).trimEnd()}...`;
}

/**
 * Formats an ISO timestamp into a short YYYY-MM-DD date string.
 *
 * @param {string} isoString - ISO-8601 timestamp from Jira.
 * @returns {string} Date portion or fallback label.
 */
function formatDate(isoString) {
  if (!isoString || typeof isoString !== 'string') {
    return 'unknown-date';
  }
  return isoString.slice(0, 10);
}

/**
 * Maps Jira HTTP error status codes to clear, user-friendly messages.
 *
 * @param {number} status - HTTP status code returned by Jira.
 * @param {string} issueKey - Validated Jira issue key.
 * @returns {string} Human-readable error explanation.
 */
function formatJiraError(status, issueKey) {
  if (status === 404) {
    // Jira returns 404 both when an issue does not exist and when the caller
    // lacks Browse Projects permission on a private project.
    console.log(`[getIssueContext] Outcome: not_found (${issueKey})`);
    return `Issue ${issueKey} was not found, or you do not have permission to view it.`;
  }
  if (status === 401 || status === 403) {
    console.log(`[getIssueContext] Outcome: no_permission (${issueKey}, HTTP ${status})`);
    return `You do not have permission to view Jira issue ${issueKey}.`;
  }
  console.log(`[getIssueContext] Outcome: api_error (${issueKey}, HTTP ${status})`);
  return `Failed to fetch Jira issue ${issueKey} (Jira returned HTTP ${status}).`;
}

/**
 * Formats the most recent comments from `fields.comment.comments`.
 *
 * @param {object} commentField - Jira `fields.comment` object.
 * @returns {string} Formatted comments section.
 */
function formatComments(commentField) {
  const comments = commentField?.comments;
  if (!Array.isArray(comments) || comments.length === 0) {
    return 'None';
  }

  const total = typeof commentField.total === 'number' ? commentField.total : comments.length;

  // Sort newest-first so we always surface the most recent discussion.
  const recent = [...comments]
    .sort((a, b) => Date.parse(b.created || 0) - Date.parse(a.created || 0))
    .slice(0, MAX_COMMENTS);

  const lines = recent.map((comment) => {
    const author = comment.author?.displayName || 'Unknown user';
    const date = formatDate(comment.created);
    const body = adfToPlainText(comment.body, { maxLength: MAX_COMMENT_LENGTH }) || '[empty comment]';
    return `- [${date}] ${author}: ${body.replace(/\n+/g, ' ')}`;
  });

  if (total > recent.length) {
    lines.push(`(Showing ${recent.length} most recent of ${total} total comments)`);
  }

  return lines.join('\n');
}

/**
 * Formats Jira issue-to-issue links (`fields.issuelinks`).
 *
 * @param {Array<object>} issuelinks - Array of Jira issue link objects.
 * @returns {string} Formatted linked issues section.
 */
function formatIssueLinks(issuelinks) {
  if (!Array.isArray(issuelinks) || issuelinks.length === 0) {
    return 'None';
  }

  const lines = issuelinks
    .map((link) => {
      const target = link.outwardIssue || link.inwardIssue;
      if (!target) {
        return '';
      }
      const relation = link.outwardIssue
        ? (link.type?.outward || link.type?.name || 'relates to')
        : (link.type?.inward || link.type?.name || 'relates to');
      const status = target.fields?.status?.name || 'Unknown status';
      const summary = target.fields?.summary || 'No summary';
      return `- ${relation} ${target.key} [${status}]: ${summary}`;
    })
    .filter(Boolean);

  return lines.length > 0 ? lines.join('\n') : 'None';
}

/**
 * Formats Jira remote links returned by `/rest/api/3/issue/{key}/remotelink`.
 *
 * @param {Array<object>} remoteLinks - Remote link objects from Jira.
 * @returns {string} Formatted remote links section.
 */
function formatRemoteLinks(remoteLinks) {
  if (!Array.isArray(remoteLinks) || remoteLinks.length === 0) {
    return 'None';
  }

  const lines = remoteLinks
    .map((link) => {
      const title = link.object?.title || 'Untitled link';
      const url = link.object?.url || '';
      const relation = link.relationship ? `${link.relationship}: ` : '';
      return url ? `- ${relation}${title} (${url})` : `- ${relation}${title}`;
    })
    .filter(Boolean);

  return lines.length > 0 ? lines.join('\n') : 'None';
}

/**
 * Formats the most recent changelog entries so Doc Drift can see what changed.
 *
 * @param {object} changelog - Expanded `changelog` object from Jira issue response.
 * @returns {string} Formatted changelog section.
 */
function formatChangelog(changelog) {
  const histories = changelog?.histories;
  if (!Array.isArray(histories) || histories.length === 0) {
    return 'None';
  }

  // Sort explicitly by `created` descending rather than relying on Jira's array order.
  const recentHistories = [...histories]
    .sort((a, b) => Date.parse(b.created || 0) - Date.parse(a.created || 0))
    .slice(0, MAX_CHANGELOG_ENTRIES);

  const lines = recentHistories.map((entry) => {
    const date = formatDate(entry.created);
    const author = entry.author?.displayName || 'Unknown user';
    const items = Array.isArray(entry.items) ? entry.items : [];

    const changes = items
      .map((item) => {
        const field = item.field || 'unknown';
        const fromVal = truncateText(
          String(item.fromString ?? 'empty').replace(/\s+/g, ' '),
          MAX_CHANGELOG_VALUE_LENGTH
        );
        const toVal = truncateText(
          String(item.toString ?? 'empty').replace(/\s+/g, ' '),
          MAX_CHANGELOG_VALUE_LENGTH
        );
        return `${field}: "${fromVal}" -> "${toVal}"`;
      })
      .join('; ');

    return `- [${date}] ${author}: ${changes || 'No field details recorded'}`;
  });

  return lines.join('\n');
}

/**
 * Forge Rovo action handler for `get_issue_context`.
 *
 * @param {object} payload - Action inputs and Rovo context (`payload.issueKey`, `payload.context`).
 * @returns {Promise<string>} Compact plain-text summary of the Jira issue, or a clear error message.
 */
export async function getIssueContext(payload) {
  // Prefer the explicit action input, falling back to the active Jira view context if omitted.
  const rawIssueKey = payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '';
  const issueKey = typeof rawIssueKey === 'string' ? rawIssueKey.trim().toUpperCase() : '';
  const isValidKey = Boolean(issueKey && ISSUE_KEY_PATTERN.test(issueKey));

  // Log only a validated issue key at entry so arbitrary input or secrets are never logged.
  console.log(`[getIssueContext] Start: issueKey=${isValidKey ? issueKey : 'invalid-format'}`);

  if (!isValidKey) {
    console.log('[getIssueContext] Outcome: invalid_key');
    return `Invalid Jira issue key "${String(rawIssueKey)}". Provide an issue key made of the project letters, a hyphen, and a number.`;
  }

  let issueData;
  try {
    // Request only the fields Doc Drift needs plus expanded changelog, running
    // `.asUser()` so Jira enforces the current user's project/issue permissions.
    const issueResponse = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}?expand=changelog&fields=summary,status,description,comment,issuelinks`
    );

    if (!issueResponse.ok) {
      return formatJiraError(issueResponse.status, issueKey);
    }

    issueData = await issueResponse.json();
  } catch (error) {
    console.log(`[getIssueContext] Outcome: api_error (${issueKey}, ${error?.message || 'Unknown error'})`);
    return `Unable to fetch Jira issue ${issueKey} due to an API error: ${error?.message || 'Unknown error'}.`;
  }

  // Fetch remote links separately because Jira does not embed them inside `/issue/{key}`.
  let remoteLinksSection = 'None';
  try {
    const remoteLinkResponse = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}/remotelink`
    );

    if (remoteLinkResponse.ok) {
      const remoteLinks = await remoteLinkResponse.json();
      remoteLinksSection = formatRemoteLinks(remoteLinks);
    } else {
      console.log(`[getIssueContext] Remote links API error (${issueKey}, HTTP ${remoteLinkResponse.status})`);
      remoteLinksSection = `Could not load remote links (Jira returned HTTP ${remoteLinkResponse.status}).`;
    }
  } catch (error) {
    console.log(`[getIssueContext] Remote links API error (${issueKey}, ${error?.message || 'Unknown error'})`);
    remoteLinksSection = 'Could not load remote links due to an API error.';
  }

  const fields = issueData?.fields || {};
  const summary = fields.summary || 'No summary';
  const status = fields.status?.name || 'Unknown';
  const descriptionText = adfToPlainText(fields.description, { maxLength: MAX_DESCRIPTION_LENGTH })
    || 'No description provided.';

  console.log(`[getIssueContext] Outcome: success (${issueKey})`);

  return [
    `Issue: ${issueData.key || issueKey}`,
    `Summary: ${summary}`,
    `Status: ${status}`,
    '',
    'Description:',
    descriptionText,
    '',
    'Recent Comments:',
    formatComments(fields.comment),
    '',
    'Linked Issues:',
    formatIssueLinks(fields.issuelinks),
    '',
    'Remote Links:',
    remoteLinksSection,
    '',
    'Recent Changelog:',
    formatChangelog(issueData.changelog),
  ].join('\n');
}
