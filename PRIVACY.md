# Privacy Policy — Doc Drift

**Effective Date:** December 15, 2026

This Privacy Policy explains how **Doc Drift** (an Atlassian Forge Rovo Agent app) handles data when installed on an Atlassian Cloud site (Jira and Confluence).

---

## 1. Architecture & Data Processing

- **100% Atlassian Forge Hosted:** Doc Drift runs entirely on Atlassian's Forge platform (`nodejs24.x`). It does **not** transmit data to external servers, third-party APIs, analytics providers, or external databases.
- **User-Scoped Access (`.asUser()`):** All Jira and Confluence API requests execute under the invoking user's Atlassian permissions. Doc Drift can only read issues, search pages, read pages, or post comments that the active user is already authorized to access.
- **Rovo Processing:** Issue context and Confluence page plain text returned by Doc Drift actions (`get_issue_context` and `find_related_pages`) are passed directly to Atlassian Rovo within your Atlassian Cloud session to generate the drift analysis.

---

## 2. Permissions & Scopes Used

Doc Drift requests only the minimum Forge scopes required to operate:

- `read:jira-work` — Read Jira issue summary, status, description, comments, issue links, remote links, and changelog entries.
- `read:page:confluence` — Read Confluence page metadata and `atlas_doc_format` page bodies for drift comparison and page title verification.
- `search:confluence` — Run CQL searches in Confluence on behalf of the invoking user to find related pages.
- `write:comment:confluence` — Post a Confluence footer comment only after the user explicitly confirms a preview.
- `storage:app` — Store short-lived, single-use confirmation tokens in Forge Key-Value Storage (`@forge/kvs`).

---

## 3. Data Storage & Retention

- **No Persistent Personal Data Storage:** Doc Drift does not persist Jira issue contents, Confluence page contents, comment text, user profiles, email addresses, or plaintext `accountId` values.
- **Ephemeral Confirmation Tokens:** When preparing a comment preview (`post_comment` Phase 1), Doc Drift stores a temporary record in Atlassian Forge Key-Value Storage (`@forge/kvs`) containing only:
  - `hash`: A one-way SHA-256 digest computed from `[accountId, pageId, pageTitle.toLowerCase(), commentBody]`
  - `expiresAt`: An expiration timestamp set to **10 minutes** from creation (with a 10-minute Forge KVS TTL)
- **Immediate Deletion:** When the user confirms and Phase 2 executes (or if an expired token is checked), the record is deleted immediately before posting the comment to Confluence. Unconfirmed records expire after 10 minutes and are automatically purged by Forge KVS TTL.

---

## 4. Application Logs

Doc Drift logs operational metadata (such as Jira issue keys, Confluence page IDs, URL host validation checks, and action outcome labels) to Forge app logs for debugging. It **never** logs Confluence page content, comment bodies, confirmation tokens, or user credentials.

---

## 5. Data Removal & Contact

- Because Doc Drift stores no persistent user data, uninstalling the app from your Atlassian site removes all app-scoped storage.
- For privacy questions, support, or security reports, please open an issue in this repository or contact the app maintainer at: **<your-support-email-or-github-issues-url>**.
