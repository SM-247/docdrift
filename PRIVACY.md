# Privacy Policy — Doc Drift

**Effective Date:** December 15, 2026

This Privacy Policy explains how **Doc Drift** (an Atlassian Forge app with a Rovo agent and a Jira issue panel) handles data when installed on an Atlassian Cloud site (Jira and Confluence).

---

## 1. Architecture & Data Processing

- **Atlassian Forge Hosted:** Doc Drift runs on Atlassian's Forge platform (`nodejs24.x`). Its backend code does not transmit user data to external servers, third-party APIs, analytics providers, or external databases. The Jira issue panel icon image in `manifest.yml` is loaded from `developer.atlassian.com`.
- **User-Scoped Access (`.asUser()`):** All Jira and Confluence API requests execute under the invoking user's Atlassian permissions. Doc Drift can only read issues, search pages, read pages, or post comments that the active user is authorized to access.
- **Rovo and Issue Panel Data Flow:** Issue context and Confluence page plain text returned by `get_issue_context` and `find_related_pages` are passed to Atlassian Rovo within the active Atlassian Cloud session. The Jira issue panel's backend (`issuePanelResolver`) returns discovered Confluence page IDs, titles, links, spaces, last-updated dates, discovery sources, `issueKey`, `totalFound`, `usedSpaceHints`, and `searchTerms` to the UI Kit panel (`src/frontend/index.jsx`).

---

## 2. Permissions & Scopes Used

- `read:jira-work` — Read Jira issue summary, status, description, comments, issue links, remote links, and changelog entries.
- `read:page:confluence` — Read Confluence page metadata and `atlas_doc_format` page bodies for drift comparison and page title verification.
- `search:confluence` — Run CQL page searches and space sweeps in Confluence as the invoking user.
- `write:comment:confluence` — Post a Confluence footer comment via `post_comment` after two-phase confirmation.
- `storage:app` — Store, read, and delete confirmation records in Forge Key-Value Storage (`@forge/kvs`).

---

## 3. Data Storage & Retention

- **No Persistent User Data Storage:** Doc Drift does not persistently store Jira issue contents, Confluence page contents, comment text, user profiles, email addresses, or plaintext `accountId` values.
- **Temporary Confirmation Records:** When preparing a comment preview (`post_comment` Phase 1), Doc Drift stores a record in Atlassian Forge Key-Value Storage (`@forge/kvs`) keyed by `post-comment-confirm:<token>` containing only:
  - `hash`: A SHA-256 hex digest computed from `JSON.stringify([accountId, pageId, pageTitle.toLowerCase(), commentBody])`
  - `expiresAt`: An expiration timestamp set to **10 minutes** from creation (with a 10-minute Forge KVS TTL)
- **Deletion and Cleanup:** Confirmation records are deleted immediately when used in Phase 2 (before the Confluence `POST` call), and expired records are deleted if checked in Phase 2. Unconsumed expired records are removed by Forge's asynchronous TTL cleanup, which can take up to 48 hours (while the app rejects expired records after 10 minutes by comparing the stored expiry time with the current time).

---

## 4. Application Logs

Doc Drift logs operational metadata—issue keys, page IDs, comment IDs, outcome labels, HTTP status codes, host names of links (`linkHost`, `siteHost`), space keys, counts, and error messages (including URL validation failure reasons and `commentBody.length` when rejected over 2000 characters)—to Forge app logs. Page content, comment text, confirmation tokens, and user credentials are not logged.

---

## 5. Data Removal & Contact

- Because Doc Drift stores only temporary confirmation records, uninstalling the app from your Atlassian site removes all app-scoped storage.
- For privacy questions, support, or security reports, please open an issue in this repository or contact the app maintainer at: **shreya24mishra05@gmail.com**.
