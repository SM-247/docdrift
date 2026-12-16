# Doc Drift

**Codegeist 2026** — *Build with context. Ship with confidence.*

Doc Drift is an **Atlassian Forge** app with a **Rovo Agent** (`rovo:agent`) and a **Jira Issue Panel** (`jira:issuePanel`). Given a Jira issue that changed something, it retrieves the issue details, finds related Confluence pages, compares the Confluence text against the Jira changes, separates active conflicting pages from historical records, and posts a Confluence footer comment only after a two-phase user confirmation flow.

- **Install on Your Site:** [Install Doc Drift on Atlassian Cloud](https://developer.atlassian.com/console/install/41cc7e7c-16e9-446e-adf2-94dc0c9b9ef9?signature=AYABePxSbc6IxQ%2FSwMfLiJ86wwsAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBGa3qWjWgXvvrRD55hJ1dQQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJ0LPIOzb2ggQGq%2BAAIBEIA7iCCA6XcCz%2BgMlmHKmFRfzq9WcUssqRJqrTNs1HM6CPO4GufHQePSrEuw84ROVQZAu3jG0YdrgE5qg28AB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEX30vwjZBni8POkLdcHBhlAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMepbZehh9ZnHRNNywAgEQgDsEVNoO3RN%2ByCIu5C6%2Fmz3PmE%2FCQ9n1w9wSOGV8Td99is9U0Lgr%2Bb5KuqxZgwtRWFaBwr896%2FuUG%2BNgzwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAcp7vN22EbbFaQpj1cqMgRQAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxfwF2WMWISNedEm6oCARCAO2CPIfC%2BIvd3ou1PGzV7%2FSqYcIQgqKT4sj2WMWDoLVqUXJYGF7AqmWX6nfWtdwQHznj%2Fs5Fiu%2FnNgHclAgAAAAAMAAAQAAAAAAAAAAAAAAAAAGsn1eXieW6ILE%2BrlcrAkTr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJJrzQ3jqPSbg6W%2Fdl%2B9KfYTGa6EiqLHtkkwsbK48jeDYUtyJIdyqPvpRt6wKJN%2BiLSYC9JATJ%2BkAlQ4khbgS54nvI%3D&product=jira&product=confluence)
- **Privacy Policy:** [`PRIVACY.md`](PRIVACY.md)

---

## Architecture & Modules

Defined in [`manifest.yml`](manifest.yml) on Forge `nodejs24.x`:

- **Rovo Agent (`rovo:agent`):** `doc-drift-agent` (*Doc Drift*)
- **Jira Issue Panel (`jira:issuePanel`, `render: native`):** `doc-drift-issue-panel` → [`src/frontend/index.jsx`](src/frontend/index.jsx) (`@forge/react` UI Kit components and `@forge/bridge` `invoke` and `rovo.open`) backed by [`src/resolvers/issuePanelResolver.js`](src/resolvers/issuePanelResolver.js). The panel icon is loaded from `developer.atlassian.com`.
- **Actions (`action`):**
  - `get_issue_context` (`actionVerb: GET`) → [`src/actions/getIssueContext.js`](src/actions/getIssueContext.js): fetches summary, status, description (up to 2500 characters), up to 5 recent comments (500 characters each), issue links, remote links, and up to 10 recent changelog entries (150 characters per field value).
  - `find_related_pages` (`actionVerb: GET`) → [`src/actions/findRelatedPages.js`](src/actions/findRelatedPages.js): exports `fetchRelatedPagesForIssue` (shared with the Jira issue panel resolver) and `discoverPages`.
  - `post_comment` (`actionVerb: CREATE`) → [`src/actions/postComment.js`](src/actions/postComment.js): posts a Confluence footer comment only after a two-phase token check.
- **Shared ADF Helper:** [`src/utils/adfToPlainText.js`](src/utils/adfToPlainText.js) converts Atlassian Document Format (ADF) JSON into plain text for both Jira issues and Confluence pages.

### Multi-Source Page Discovery (`discoverPages`)
1. **User-supplied target (`user_input`)** — optional Confluence URL (`/spaces/<KEY>/pages/<id>/<title>` or `viewpage.action?pageId=<id>`) or numeric page ID. Rejects non-`.atlassian.net` hosts (when `siteOrigin` is Forge's `api.atlassian.com` gateway) and unrecognized URL shapes.
2. **Jira remote links (`remote_link`)** — extracts Confluence page IDs on `.atlassian.net` and infers space keys as search hints.
3. **Space sweep (`space_sweep`)** — when a space hint is available, queries up to 10 recently modified pages in those spaces (`ORDER BY lastmodified DESC`).
4. **Weighted two-tier CQL search (`cql_precise`, `cql_broad`)** — extracts up to 6 non-stopword, non-numeric terms (`extractSearchTerms`) weighted by summary placement, alphanumeric codes (`v2`, `oauth2`), identifier shape, word length, and repeated-term frequency (capped at 3 occurrences). Searches hinted spaces first (falling back to all spaces if zero matches), merges candidates, prioritizes by source (`user_input`, `remote_link`, `space_sweep`, `cql_precise`, `cql_broad`), and fetches up to 8 pages (`5` shown in the Jira issue panel), trimming each page body to 3000 characters.

---

## Permissions, Confirmation Flow & Logging

- **User-scoped API calls (`.asUser()`):** All Jira and Confluence REST API calls run via `api.asUser()`.
- **Two-phase confirmation in `post_comment`:**
  1. **Phase 1 (no `confirmationToken`):** Checks that the page exists and is not deleted or trashed, checks that `pageTitle` matches the page's real title (trimmed, case-insensitive), computes a SHA-256 hash of `JSON.stringify([accountId, pageId, pageTitle.toLowerCase(), commentBody])`, stores `{ hash, expiresAt }` in Forge KVS (`@forge/kvs`) with a 10-minute TTL, and returns a preview plus a random 48-character hex token without posting.
  2. **Phase 2 (`confirmationToken` supplied):** Loads the KVS record, checks that the record exists and the stored expiry time is compared with the current time (`now() > storedRecord.expiresAt`), compares the stored hash against the recomputed hash with `timingSafeEqual`, deletes the KVS record before calling Confluence, converts plain text to ADF JSON (`plainTextToAdf`, no HTML markup), and posts via `POST /wiki/api/v2/footer-comments`.
- **Logging:** Logs record issue keys, page IDs, comment IDs, outcome labels, HTTP status codes, host names of links (`linkHost`, `siteHost`), space keys, counts, and error messages (including URL validation failure reasons and `commentBody.length` if it exceeds 2000 characters). Page content, comment text, and confirmation tokens are not logged.

### Scopes (`permissions.scopes`)

| Scope | Used For |
| :--- | :--- |
| `read:jira-work` | Read Jira issue fields, comments, issue links, changelog, and remote links (`get_issue_context`, `find_related_pages`, `issuePanelResolver`). |
| `read:page:confluence` | Fetch Confluence page metadata and `atlas_doc_format` bodies (`find_related_pages`, `issuePanelResolver`) and verify page title/status before commenting (`post_comment`). |
| `search:confluence` | Run CQL page searches and space sweeps via `GET /wiki/rest/api/search` (`find_related_pages`, `issuePanelResolver`). |
| `write:comment:confluence` | Create Confluence footer comments via `POST /wiki/api/v2/footer-comments` (`post_comment`). |
| `storage:app` | Store, read, and delete confirmation records in Forge KVS (`post_comment`). |

---

## Repository Layout

```text
DocDrift/
├── manifest.yml                    # Forge app, rovo:agent, jira:issuePanel, actions, functions, resources, scopes
├── package.json                    # Dependencies (@forge/api, @forge/bridge, @forge/kvs, @forge/react, @forge/resolver) and test script
├── PRIVACY.md                      # Privacy policy and Forge KVS retention details
├── src/
│   ├── index.js                    # Handler exports for Forge functions and resolvers
│   ├── actions/
│   │   ├── getIssueContext.js      # get_issue_context action
│   │   ├── findRelatedPages.js     # find_related_pages action, discoverPages(), and fetchRelatedPagesForIssue()
│   │   └── postComment.js          # post_comment two-phase confirmation action
│   ├── resolvers/
│   │   └── issuePanelResolver.js   # Backend resolver for jira:issuePanel (getRelatedDocs)
│   ├── frontend/
│   │   └── index.jsx               # UI Kit (@forge/react) panel and rovo.open() launcher
│   └── utils/
│       └── adfToPlainText.js       # Shared ADF-to-plain-text converter
└── test/
    ├── adfHelpers.test.js          # Unit tests for adfToPlainText and plainTextToAdf
    ├── findRelatedPages.test.js    # Unit tests for URL parsing and search term extraction
    └── postComment.test.js         # Unit tests for two-phase confirmation logic and log redaction
```

---

## Testing

### (a) Automated

Doc Drift includes **17 offline unit tests across 3 test files** using Node's built-in `node:test` and `node:assert` modules (no external test dependencies, no network calls):

```bash
npm test
forge lint
```

- `npm test` requires **Node 18 or newer** (tested on **Node 22**). Because `package.json` does not set `"type": "module"`, Node prints a `MODULE_TYPELESS_PACKAGE_JSON` warning for the ES module test files; this warning is harmless.
- What the 17 unit tests cover:
  - **Confirmation token logic (`test/postComment.test.js`, 5 tests with fake in-memory storage and fake Confluence client):** Phase 1 stores a token and posts nothing; Phase 2 deletes the token before posting once; token replay is rejected; mismatch of user, page ID, page title, or comment text is rejected; Phase 1 title mismatch stores and posts nothing; expired token (`> 10` minutes) is rejected and deleted; failed Confluence `POST` (`HTTP 500`) still consumes the token; `console.log` spy confirms comment text and tokens are not logged.
  - **Page URL parsing (`test/findRelatedPages.test.js`, 7 tests):** accepts numeric page IDs, `viewpage.action?pageId=`, `/spaces/<KEY>/pages/<id>/<title>`, and `.atlassian.net` URLs when `siteOrigin` is `api.atlassian.com`; rejects non-`.atlassian.net` hosts, non-http protocols, and unrecognized shapes.
  - **Search term extraction (`test/findRelatedPages.test.js`, 2 tests):** excludes pure numbers and stopwords, keeps alphanumeric codes (`v2`, `oauth2`), and caps output at 6 terms.
  - **Text conversion (`test/adfHelpers.test.js`, 3 tests):** `adfToPlainText` renders representative ADF nodes, preserves literal `<script>` text, and truncates at `maxLength`; `plainTextToAdf` builds ADF paragraphs and `hardBreak` nodes with angle brackets kept as literal text.
- `getIssueContext.js`, Confluence/Jira API calls inside `findRelatedPages.js`, `issuePanelResolver.js`, and `src/frontend/index.jsx` do not have automated unit tests.

### (b) Manual

Agent wording varies between runs, so chat behavior is checked by hand, not by automated tests. The following cases were checked manually on a demo site (`one-atlas-ivee.atlassian.net`, `development` environment):

| Case | Date(s) | Sample Size & Observed Result |
| :--- | :--- | :--- |
| **Rate-limit change with a linked page (`PAY-1`: `100` → `500 req/min`)** | 2026-12-15 | Two runs: flagged `API Guidelines` (`2752533`, `"100 requests per minute"`) and `Developer Onboarding` (`2719754`, `"around a hundred"`), and listed `Rate Limiting Design 2024` (`2719771`) as historical. |
| **Endpoint rename without a link (`PAY-4`: `/v1/charges` → `/v1/payments`)** | 2026-12-15, 2026-12-16 | Multiple runs: site-wide CQL search (`spaces=all`) found `Payments API Reference` (`2818058`) and 2021 `ITO` postmortems (marked historical). One run on 2026-12-16 refused a comment on historical page `950377`; external/malformed URL inputs (`example.com`, unrecognized URL shape) were rejected in one run each on 2026-12-15. Jira issue panel showed `Exact match` and `Text match` candidates (one check, 2026-12-16). |
| **Typo fix, clean case (`PAY-5`)** | 2026-12-15, 2026-12-16 | Two chat runs reported `"No drift found in the 8 pages I checked"`. Jira issue panel showed `5 of 8` candidate pages (one check, 2026-12-16). |
| **Sparse issue (`PAY-6`: `"Increase timeout"`)** | 2026-12-15, 2026-12-16 | Two runs prior to the final prompt edit: one run with a supplied URL reported no drift; one run without a URL speculated on two unrelated `TK` pages and mixed a page ID in one URL. Retested on 2026-12-16 after the prompt update (one run): stated that `PAY-6` lacked enough detail (old value, new value, affected component) and asked for clarification without flagging unrelated pages. |
| **Webhook retry change (`PAY-7`: `5` → `3`, linked)** | 2026-12-14, 2026-12-15 | Two runs: flagged `Webhook Guide` (`2719845`) and listed `Rate Limiting Design 2024` (`2719771`) as historical; `post_comment` Phase 1 preview and user-confirmed Phase 2 comment post ran on `2026-12-14`–`2026-12-15`. |

---

## Known Limitations

- **Pure numbers ignored in keyword search:** `extractSearchTerms` drops pure numeric tokens (`100`, `500`), so unlinked Confluence pages are discovered only through surrounding non-stopword terms.
- **Text truncation:** Confluence page bodies are cut at `3000` characters (`get_issue_context` also caps descriptions at `2500` characters, comments at `5` / `500` characters, and changelog entries at `10` / `150` characters per value). Content beyond those limits is not read.
- **Page fetch cap:** At most `8` Confluence pages are fetched per check (`5` displayed in the Jira issue panel).
- **Confluence footer comments only:** `post_comment` posts Confluence footer comments only; it cannot edit page bodies or post Jira comments.
- **Manual invocation only:** There are no scheduled triggers or Jira event triggers; checks run only when a user opens the Jira issue panel or asks Doc Drift in Rovo chat.
- **Host restriction on page URLs:** When Jira returns Forge's `api.atlassian.com` gateway origin, `parseConfluencePageReference` requires `.atlassian.net` hosts on URLs and rejects other domains.
- **Space sweep scope:** `space_sweep` fetches up to `10` recently modified pages in hinted spaces, which suits small spaces better than large active spaces.
- **No Teamwork Graph integration:** Discovery uses Jira remote links, space sweeps, and Confluence CQL search; Teamwork Graph is not used.
- **Server-side confirmation limits:** Rovo's own action card and the agent's prompt—not the server—ensure a human approves a comment after Phase 1 returns the preview token. The server also cannot restrict `post_comment` to pages listed as conflicting in the report (it checks only read access and `pageTitle`), and there is no duplicate-comment check if two separate tokens are confirmed.

---

## Judge Quick-Start

1. Open the [install link](#doc-drift) in a browser (not inside an Atlassian admin page) and install Doc Drift on **Jira AND Confluence**. The target Atlassian Cloud site must have **Rovo** enabled. You may see one Doc Drift entry per installed product/environment in Rovo chat.
2. Create a Jira issue titled `"Increase API rate limit from 100 to 500 req/min"`, add a one-line description (for example, `"Raising the per-client limit from 100 to 500 requests per minute."`), and set its status to **Done**.
3. Create a Confluence page containing `"Clients are limited to 100 requests per minute."` and publish it.
4. In Rovo chat, choose **Doc Drift** and ask: `"Check <issue key> for documentation drift. Page: <page URL>"`. Giving the page URL is the reliable route; keyword search may miss a brand-new page for a few minutes until Confluence indexes it.
5. *(Optional)* Open the **Doc Drift** panel on the Jira issue (it may appear under the **Apps** or **`+ Add`** area below the issue summary and requires edit permission on the issue).
6. To try commenting: say `"Yes, prepare a comment for <page title>"`, approve the confirmation card, reply yes to confirm the preview, and approve the second card.

---

## CLI Deployment & Logs (Development)

```bash
npm install
npm test
forge lint
forge deploy --non-interactive --environment development
forge install --non-interactive --site <your-site>.atlassian.net --product jira --environment development
forge install --non-interactive --site <your-site>.atlassian.net --product confluence --environment development
forge logs -e development --since 15m
```

---

## Development Notes

Doc Drift was built with Atlassian Forge and Rovo. A coding assistant (Antigravity) was used during implementation under review, following project rules that required reading official Atlassian documentation before implementing platform modules, blocking `forge deploy` or `forge install` without explicit approval, and prohibiting reading, printing, or committing credentials or `.env` files.
