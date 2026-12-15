import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfluencePageReference,
  extractSearchTerms,
} from '../src/actions/findRelatedPages.js';

test('parseConfluencePageReference accepts numeric page IDs', () => {
  const result = parseConfluencePageReference('  2818058  ');
  assert.equal(result.ok, true);
  assert.equal(result.pageId, '2818058');
});

test('parseConfluencePageReference extracts page ID from viewpage.action?pageId=', () => {
  const result = parseConfluencePageReference(
    'https://one-atlas-ivee.atlassian.net/wiki/pages/viewpage.action?pageId=2752533'
  );
  assert.equal(result.ok, true);
  assert.equal(result.pageId, '2752533');
});

test('parseConfluencePageReference extracts page ID from /spaces/<KEY>/pages/<id>/<title>', () => {
  const result = parseConfluencePageReference(
    'https://one-atlas-ivee.atlassian.net/wiki/spaces/APD/pages/2719845/Webhook+Guide'
  );
  assert.equal(result.ok, true);
  assert.equal(result.pageId, '2719845');
});

test('parseConfluencePageReference accepts .atlassian.net links when siteOrigin is Forge API gateway', () => {
  const result = parseConfluencePageReference(
    'https://one-atlas-ivee.atlassian.net/wiki/spaces/APD/pages/2818058/Payments+API+Reference',
    { siteOrigin: 'https://api.atlassian.com' }
  );
  assert.equal(result.ok, true);
  assert.equal(result.pageId, '2818058');
});

test('parseConfluencePageReference rejects non-.atlassian.net hosts', () => {
  const result = parseConfluencePageReference(
    'https://example.com/spaces/APD/pages/2818058/Payments+API+Reference'
  );
  assert.equal(result.ok, false);
  assert.match(result.reason, /\.atlassian\.net/);
});

test('parseConfluencePageReference rejects non-http protocols', () => {
  const jsUrl = parseConfluencePageReference('javascript:alert(1)');
  assert.equal(jsUrl.ok, false);

  const ftpUrl = parseConfluencePageReference(
    'ftp://one-atlas-ivee.atlassian.net/wiki/spaces/APD/pages/2818058'
  );
  assert.equal(ftpUrl.ok, false);
  assert.match(ftpUrl.reason, /http or https/i);
});

test('parseConfluencePageReference rejects garbage and unrecognized URL shapes', () => {
  for (const bad of [
    '',
    '   ',
    null,
    'not-a-url-or-id',
    'https://one-atlas-ivee.atlassian.net/wiki/x/AbCdEf',
    'https://one-atlas-ivee.atlassian.net/wiki/spaces/APD/overview',
  ]) {
    const result = parseConfluencePageReference(bad);
    assert.equal(result.ok, false, `Expected rejection for: ${String(bad)}`);
  }
});

test('extractSearchTerms excludes pure numbers and stopwords while keeping alphanumeric codes', () => {
  const terms = extractSearchTerms(
    'Update oauth2 on v2 from 100 to 500',
    'Currently we should configure token limits cleanly.'
  );

  assert.ok(terms.length > 0 && terms.length <= 6);

  // Pure numbers must be excluded.
  assert.equal(terms.includes('100'), false);
  assert.equal(terms.includes('500'), false);

  // Stopwords must be excluded.
  assert.equal(terms.includes('from'), false);
  assert.equal(terms.includes('currently'), false);
  assert.equal(terms.includes('should'), false);
  assert.equal(terms.includes('update'), false);

  // Alphanumeric codes like "v2" and "oauth2" are kept.
  assert.equal(terms.includes('v2'), true);
  assert.equal(terms.includes('oauth2'), true);
});

test('extractSearchTerms caps output at 6 terms', () => {
  const terms = extractSearchTerms(
    'Increase API gateway rate_limiter timeout threshold',
    'Configure oauth2 webhook backoff idempotency pagination caching serialization'
  );

  assert.equal(terms.length, 6);
});
