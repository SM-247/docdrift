# Doc Drift

**Codegeist 2026** — *Build with context. Ship with confidence.*

Doc Drift is an **Atlassian Forge Rovo Agent** (`rovo:agent`) that connects Jira issue changes with Confluence documentation to detect stale docs, distinguish historical records from active pages, and safely post footer comments only after explicit user confirmation.

---

## Problem & Solution

When engineering teams ship changes in Jira (API endpoint renames, rate-limit updates, retry policy changes), Confluence documentation silently drifts out of date.

Doc Drift bridges Jira and Confluence context directly inside Rovo Chat:
1. **Reads real Jira change context** (`get_issue_context`) — summary, status, description, recent comments, linked issues, remote links, and changelog diffs.
2. **Discovers and reads related Confluence pages** (`find_related_pages`) — resolves Confluence remote links, runs space-scoped two-tier CQL searches (`precise` AND + `broad` OR) plus recent space sweeps (`space_sweep`), and supports an optional user-supplied URL or numeric page ID. Fetches each page via Confluence REST API v2 (`atlas_doc_format`) and converts ADF to clean plain text.
3. **Reports grounded drift in four sections** — `(a)` exact Jira quotes, `(b)` conflicting active pages with exact stale quotes and suggested replacements, `(c)` historical records (ADRs, postmortems, archived pages) left untouched, and `(d)` count-only summary of unrelated pages.
4. **Human-in-the-loop commenting** (`post_comment`) — never writes automatically. Uses a server-enforced, two-phase confirmation token stored in Forge KVS (`@forge/kvs`) before posting a Confluence footer comment as the invoking user.

---

## Architecture & Modules

Defined in [`manifest.yml`](manifest.yml) on Forge `nodejs24.x`:

- **Rovo Agent (`rovo:agent`):** `doc-drift-agent` (*Doc Drift*)
- **Actions (`action`):**
  - `get_issue_context` (`actionVerb: GET`) → [`src/actions/getIssueContext.js`](src/actions/getIssueContext.js)
  - `find_related_pages` (`actionVerb: GET`) → [`src/actions/findRelatedPages.js`](src/actions/findRelatedPages.js)
  - `post_comment` (`actionVerb: CREATE`) → [`src/actions/postComment.js`](src/actions/postComment.js)
- **Shared ADF Helper:** [`src/utils/adfToPlainText.js`](src/utils/adfToPlainText.js) converts Atlassian Document Format (ADF) JSON trees into compact plain text for both Jira issues and Confluence pages.

### Multi-Source Page Discovery (`discoverPages`)
1. **User-supplied target (`user_input`)** — optional Confluence URL (`/spaces/<KEY>/pages/<id>/<title>` or `viewpage.action?pageId=<id>`) or numeric page ID. Rejects non-`.atlassian.net` hosts and unrecognized URL shapes.
2. **Jira remote links (`remote_link`)** — extracts Confluence page IDs on `.atlassian.net` and infers the space key as a strong search hint.
3. **Space sweep (`space_sweep`)** — when a space hint is available, sweeps the 10 most recently modified pages in that space (`ORDER BY lastmodified DESC`).
4. **Weighted two-tier CQL search (`cql_precise`, `cql_broad`)** — dynamically extracts up to 6 non-stopword, non-numeric terms weighted by summary placement, alphanumeric code patterns (`v2`, `oauth2`), identifier shape, and length. Searches hinted spaces first (falling back to `spaces=all` if none match), de-duplicates candidates, prioritizes by source, and fetches up to 8 page bodies.

---

## Security & Confirmation Model

- **User-scoped API calls (`.asUser()`):** All Jira and Confluence REST API calls run via `api.asUser()`, ensuring Jira issue security and Confluence space/page permissions are strictly enforced.
- **Two-phase confirmation in `post_comment`:**
  1. **Phase 1 (no `confirmationToken`):** Verifies the page exists and is not trashed, verifies `pageTitle` matches the real Confluence page title (trimmed, case-insensitive), computes a SHA-256 digest over `[accountId, pageId, pageTitle.toLowerCase(), commentBody]`, stores `{ hash, expiresAt }` in Forge KVS (`@forge/kvs`) with a 10-minute TTL, and returns a preview + random 48-char hex token without posting.
  2. **Phase 2 (`confirmationToken` supplied):** Loads the KVS record, rejects missing/expired tokens (`Date.now() > expiresAt`), verifies the SHA-256 digest in constant time (`timingSafeEqual`), **deletes the single-use token before calling Confluence**, converts the plain text safely into ADF JSON (`atlas_doc_format`, preventing HTML injection), and posts via `POST /wiki/api/v2/footer-comments`.
- **Safe logging:** Logs only issue keys, page IDs, and outcome labels—never page contents, comment text, confirmation tokens, or credentials.

### Minimum Scopes (`permissions.scopes`)

| Scope | Reason |
| :--- | :--- |
| `read:jira-work` | Read Jira issue summary, description, comments, issue links, remote links, and changelog (`get_issue_context` & `find_related_pages`). |
| `read:page:confluence` | Fetch Confluence page metadata and `atlas_doc_format` content (`find_related_pages`) and verify page title/visibility before commenting (`post_comment`). |
| `search:confluence` | Run CQL page searches (`GET /wiki/rest/api/search`) as the user (`find_related_pages`). |
| `write:comment:confluence` | Create Confluence footer comments (`POST /wiki/api/v2/footer-comments`) after explicit user confirmation (`post_comment`). |
| `storage:app` | Store, verify, and delete single-use confirmation token records in Forge KVS (`@forge/kvs`). |

---

## Repository Layout

```text
DocDrift/
├── manifest.yml                    # Forge app, rovo:agent, actions, functions, and scopes
├── package.json                    # Dependencies (@forge/api, @forge/kvs) and test script
├── src/
│   ├── index.js                    # Handler exports for Forge functions
│   ├── actions/
│   │   ├── getIssueContext.js      # get_issue_context action
│   │   ├── findRelatedPages.js     # find_related_pages action & discoverPages()
│   │   └── postComment.js          # post_comment two-phase confirmed action
│   └── utils/
│       └── adfToPlainText.js       # Shared ADF-to-plain-text converter
└── test/
    ├── adfHelpers.test.js          # Unit tests for adfToPlainText & plainTextToAdf
    ├── findRelatedPages.test.js    # Unit tests for URL parsing & term extraction
    └── postComment.test.js         # Unit tests for two-phase confirmation & log safety
```

---

## Setup, Deployment & Installation

### Prerequisites
- Node.js 22+ (app runtime is `nodejs24.x`)
- [Atlassian Forge CLI](https://developer.atlassian.com/platform/forge/cli-reference/) logged in (`forge login`)
- An Atlassian Cloud site with **Jira**, **Confluence**, and **Rovo** enabled

### 1. Install Dependencies & Validate
```bash
npm install
npm test
forge lint
```

### 2. Deploy & Install on Your Site
```bash
forge deploy --non-interactive --environment development
forge install --non-interactive --site <your-site>.atlassian.net --product jira --environment development
forge install --non-interactive --site <your-site>.atlassian.net --product confluence --environment development
```
*(If upgrading an existing installation after scope changes, add `--upgrade` to `forge install`.)*

### 3. Monitor Logs
```bash
forge logs -e development --since 15m
```

---

## Testing

Doc Drift includes an offline unit test suite built with Node's native `node:test` and `node:assert` (zero external test dependencies, zero network calls):

```bash
npm test
```

Tests cover:
- Confluence URL & ID validation (`parseConfluencePageReference`)
- Weighted CQL search term extraction (`extractSearchTerms`)
- ADF conversion and HTML-injection safety (`adfToPlainText`, `plainTextToAdf`)
- Two-phase `postComment` flow with mock KVS and mock Confluence API clients (token lifecycle, single-use deletion prior to POST, user/page/title/body hash binding, expiration, and `console.log` redaction checks)

---

## Example Rovo Chat Usage

- `"Check which Confluence pages are out of date for <ISSUE-KEY>"`
- `"Summarize what changed in <ISSUE-KEY>"`
- `"Check <ISSUE-KEY> against https://<your-site>.atlassian.net/wiki/spaces/<SPACE>/pages/<PAGE-ID>/<Title>"`
- After reviewing the drift report: `"Yes, prepare a comment for <Page Title>"`, review the exact preview, then reply `"Yes, post it"` to confirm.
