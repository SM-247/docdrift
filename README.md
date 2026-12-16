# Doc Drift

**Codegeist 2026** — *Build with context. Ship with confidence.*

Doc Drift is an **Atlassian Forge Rovo Agent** (`rovo:agent`) and **Jira Issue Panel** (`jira:issuePanel`) that connects Jira issue changes with Confluence documentation to detect stale docs, distinguish historical records from active pages, and safely post footer comments only after explicit user confirmation.

- **Install on Your Site:** [Install Doc Drift on Atlassian Cloud](https://developer.atlassian.com/console/install/41cc7e7c-16e9-446e-adf2-94dc0c9b9ef9?signature=AYABePxSbc6IxQ%2FSwMfLiJ86wwsAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBGa3qWjWgXvvrRD55hJ1dQQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJ0LPIOzb2ggQGq%2BAAIBEIA7iCCA6XcCz%2BgMlmHKmFRfzq9WcUssqRJqrTNs1HM6CPO4GufHQePSrEuw84ROVQZAu3jG0YdrgE5qg28AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEX30vwjZBni8POkLdcHBhlAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMepbZehh9ZnHRNNywAgEQgDsEVNoO3RN%2ByCIu5C6%2Fmz3PmE%2FCQ9n1w9wSOGV8Td99is9U0Lgr%2Bb5KuqxZgwtRWFaBwr896%2FuUG%2BNgzwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAcp7vN22EbbFaQpj1cqMgRQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxfwF2WMWISNedEm6oCARCAO2CPIfC%2BIvd3ou1PGzV7%2FSqYcIQgqKT4sj2WMWDoLVqUXJYGF7AqmWX6nfWtdwQHznj%2Fs5Fiu%2FnNgHclAgAAAAAMAAAQAAAAAAAAAAAAAAAAAGsn1eXieW6ILE%2BrlcrAkTr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJJrzQ3jqPSbg6W%2Fdl%2B9KfYTGa6EiqLHtkkwsbK48jeDYUtyJIdyqPvpRt6wKJN%2BiLSYC9JATJ%2BkAlQ4khbgS54nvI%3D&product=jira&product=confluence) *(install into both **Jira** and **Confluence** on an Atlassian Cloud site with **Rovo** enabled)*
- **Privacy Policy:** [`PRIVACY.md`](PRIVACY.md)

---

## Problem & Solution

When engineering teams ship changes in Jira (API endpoint renames, rate-limit updates, retry policy changes), Confluence documentation silently drifts out of date.

Doc Drift bridges Jira and Confluence context from the issue view directly into Rovo Chat:
1. **In-issue preview & one-click Rovo launch (`jira:issuePanel`):** Right on any Jira issue (**`+ Add` / `Apps` → Doc Drift**), a native UI Kit panel previews up to 5 discovered Confluence candidate pages with source badges (`Linked`, `Exact match`, `Recent in space`, `Text match`) and launches `Doc Drift` in the Rovo sidebar via `rovo.open()`.
2. **Reads real Jira change context** (`get_issue_context`) — summary, status, description, recent comments, linked issues, remote links, and changelog diffs.
3. **Discovers and reads related Confluence pages** (`find_related_pages`) — resolves Confluence remote links, runs space-scoped two-tier CQL searches (`precise` AND + `broad` OR) plus recent space sweeps (`space_sweep`), and supports an optional user-supplied URL or numeric page ID. Fetches each page via Confluence REST API v2 (`atlas_doc_format`) and converts ADF to clean plain text.
4. **Reports grounded drift in four sections** — `(a)` exact Jira quotes, `(b)` conflicting active pages with exact stale quotes and suggested replacements, `(c)` historical records (ADRs, postmortems, archived pages) left untouched, and `(d)` count-only summary of unrelated pages.
5. **Human-in-the-loop commenting** (`post_comment`) — never writes automatically. Uses a server-enforced, two-phase confirmation token stored in Forge KVS (`@forge/kvs`) before posting a Confluence footer comment as the invoking user.

---

## Architecture & Modules

Defined in [`manifest.yml`](manifest.yml) on Forge `nodejs24.x`:

- **Rovo Agent (`rovo:agent`):** `doc-drift-agent` (*Doc Drift*)
- **Jira Issue Panel (`jira:issuePanel`, `render: native`):** `doc-drift-issue-panel` → [`src/frontend/index.jsx`](src/frontend/index.jsx) (`@forge/react` + `@forge/bridge` `invoke` & `rovo.open`) backed by [`src/resolvers/issuePanelResolver.js`](src/resolvers/issuePanelResolver.js)
- **Actions (`action`):**
  - `get_issue_context` (`actionVerb: GET`) → [`src/actions/getIssueContext.js`](src/actions/getIssueContext.js)
  - `find_related_pages` (`actionVerb: GET`) → [`src/actions/findRelatedPages.js`](src/actions/findRelatedPages.js) (shared `fetchRelatedPagesForIssue` pipeline reused by the Jira issue panel)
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
├── manifest.yml                    # Forge app, rovo:agent, jira:issuePanel, actions, functions, resources, scopes
├── package.json                    # Dependencies (@forge/api, @forge/bridge, @forge/kvs, @forge/react, @forge/resolver) and test script
├── PRIVACY.md                      # Privacy policy & Forge KVS retention details
├── src/
│   ├── index.js                    # Handler exports for Forge functions & resolvers
│   ├── actions/
│   │   ├── getIssueContext.js      # get_issue_context action
│   │   ├── findRelatedPages.js     # find_related_pages action, discoverPages(), & shared fetchRelatedPagesForIssue()
│   │   └── postComment.js          # post_comment two-phase confirmed action
│   ├── resolvers/
│   │   └── issuePanelResolver.js   # Backend resolver for jira:issuePanel (getRelatedDocs)
│   ├── frontend/
│   │   └── index.jsx               # UI Kit (@forge/react) panel & rovo.open() launcher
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

### Automated Unit Tests (`node:test`)

Doc Drift includes **17 offline unit tests** across 3 suites built with Node's native `node:test` and `node:assert` (zero external test dependencies, zero network calls):

```bash
npm test
forge lint
```

Unit tests cover:
- Confluence URL & ID validation (`parseConfluencePageReference`)
- Weighted CQL search term extraction (`extractSearchTerms`)
- ADF conversion and HTML-injection safety (`adfToPlainText`, `plainTextToAdf`)
- Two-phase `postComment` flow with mock KVS and mock Confluence API clients (token lifecycle, single-use deletion prior to POST, user/page/title/body hash binding, expiration, and `console.log` redaction checks)

### End-to-End Behavioral Verification Matrix

| Scenario | Setup / Input | Expected Behavior | Safeguard Verified |
| :--- | :--- | :--- | :--- |
| **Jira Issue Panel → Rovo** | Open any Jira issue → **`+ Add` / `Apps` → Doc Drift** | Previews up to 5 candidate Confluence pages with source badges (`Linked`, `Exact match`, `Recent in space`, `Text match`); **Check Doc Drift in Rovo** opens `Doc Drift` for that issue | Shared `.asUser()` pipeline & `rovo.open()` |
| **Semantic & Numeric Drift** | Limit change (e.g. `100` → `500 req/min`) + doc saying `"around a hundred"` | Quotes Jira change in `(a)` and flags both numeric and worded stale lines in `(b)` with suggested replacements | Grounded quotes & exact `[Title](url)` + Page ID |
| **Unlinked Issue CQL Search** | Endpoint rename with no Jira remote link | Falls back to weighted two-tier CQL (`precise` AND + `broad` OR) across `spaces=all` and finds matching pages | Dynamic term extraction (no hardcoded terms) |
| **Historical Record Exclusion** | Issue keywords match archived design docs or old postmortems | Names them in `(c)` as historical records with **no edit proposed** | Preserves historical records untouched |
| **Zero False Positives** | Unrelated typo fix with no doc conflict | Outputs `"No drift found in the N pages I checked"` | Refuses to fabricate stale claims |
| **Sparse / Vague Issue** | Summary-only ticket with no concrete old/new value | States plainly that the issue lacks detail to verify drift and asks what changed; flags zero pages | Anti-speculation prompt guardrail |
| **Two-Phase Comment & Historical Guardrail** | Ask to comment on `(c)` historical vs `(b)` conflicting page | Refuses historical pages; Phase 1 returns preview + 10-min token without posting; Phase 2 deletes single-use SHA-256 token before `POST` | `@forge/kvs` hash lock & safe ADF (`plainTextToAdf`) |
| **Invalid Input / Bad URL** | Fresh chat with no issue or non-`.atlassian.net` URL | Asks for the issue key or rejects invalid host/URL shape and stops without retrying blindly | Host check & `ISSUE_KEY_PATTERN` |

---

## Try It on Any Site in 2 Minutes

1. Install Doc Drift onto a Jira + Confluence Cloud site (with Rovo enabled) using the [installation link](#doc-drift) or CLI steps above.
2. Create a Confluence page containing `"Clients are limited to 100 requests per minute."`
3. Create a Jira issue titled `"Increase API rate limit from 100 to 500 req/min"` (optionally link the Confluence page or leave it unlinked).
4. On the Jira issue, click **`+ Add` / `Apps` → Doc Drift** → **Check Doc Drift in Rovo** (or open Rovo Chat directly):
   - Review sections `(a)`–`(d)`.
   - Reply `"Yes, prepare a comment for <Page Title>"` to inspect the Phase 1 preview.
   - Reply `"Yes, post it"` to publish the footer comment to Confluence.
