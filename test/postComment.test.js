import test from 'node:test';
import assert from 'node:assert/strict';
import { postComment } from '../src/actions/postComment.js';

function createFakeHarness({
  pageTitle = 'Payments API Reference',
  pageStatus = 'current',
  postHttpStatus = 201,
  initialNow = 1_700_000_000_000,
} = {}) {
  const store = new Map();
  const operations = [];
  const postCalls = [];
  let currentNow = initialNow;

  const kvsClient = {
    async set(key, value, options) {
      operations.push({ op: 'KVS_SET', key, options });
      store.set(key, value);
    },
    async get(key) {
      operations.push({ op: 'KVS_GET', key });
      return store.get(key);
    },
    async delete(key) {
      operations.push({ op: 'KVS_DELETE', key });
      store.delete(key);
    },
  };

  const apiClient = {
    asUser() {
      return {
        async requestConfluence(routeObj, options = {}) {
          const path = routeObj?.value_ ?? String(routeObj);
          const method = options.method || 'GET';

          if (method === 'GET' && path.startsWith('/wiki/api/v2/pages/')) {
            operations.push({ op: 'GET_PAGE', path });
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  id: path.split('/').pop(),
                  title: pageTitle,
                  status: pageStatus,
                };
              },
            };
          }

          if (method === 'POST' && path === '/wiki/api/v2/footer-comments') {
            operations.push({ op: 'POST_COMMENT', path });
            const parsedBody = JSON.parse(options.body);
            postCalls.push(parsedBody);

            if (postHttpStatus >= 400) {
              return {
                ok: false,
                status: postHttpStatus,
                async json() {
                  return {};
                },
              };
            }

            return {
              ok: true,
              status: postHttpStatus,
              async json() {
                return {
                  id: '998877',
                  _links: {
                    base: 'https://one-atlas-ivee.atlassian.net/wiki',
                    webui: `/spaces/APD/pages/${parsedBody.pageId}#comment-998877`,
                  },
                };
              },
            };
          }

          throw new Error(`Unexpected requestConfluence call: ${method} ${path}`);
        },
      };
    },
  };

  return {
    deps: {
      apiClient,
      kvsClient,
      now: () => currentNow,
    },
    advanceTime(ms) {
      currentNow += ms;
    },
    store,
    operations,
    postCalls,
  };
}

function extractToken(phase1Output) {
  const match = phase1Output.match(/Confirmation Token: ([a-f0-9]{48})/i);
  assert.ok(match, 'Expected Phase 1 output to contain a 48-char hex Confirmation Token');
  return match[1];
}

function spyConsoleLog() {
  const logged = [];
  const original = console.log;
  console.log = (...args) => {
    logged.push(args.map((arg) => String(arg)).join(' '));
  };
  return {
    logged,
    restore() {
      console.log = original;
    },
  };
}

const BASE_CONTEXT = { principal: { accountId: 'user-123' } };

test('postComment phase 1 posts nothing, stores token, and phase 2 posts once after deleting token', async () => {
  const harness = createFakeHarness({ pageTitle: 'Payments API Reference' });
  const logSpy = spyConsoleLog();
  const secretComment = 'Update /v1/charges to /v1/payments <script>alert(1)</script>';

  try {
    // Phase 1
    const phase1Result = await postComment(
      {
        pageId: '2818058',
        pageTitle: 'payments api reference', // case-insensitive match
        commentBody: secretComment,
      },
      BASE_CONTEXT,
      harness.deps
    );

    assert.match(phase1Result, /NOTHING has been posted yet/i);
    assert.match(phase1Result, /Page Title: Payments API Reference/);
    assert.equal(harness.postCalls.length, 0);
    assert.equal(harness.store.size, 1);

    const token = extractToken(phase1Result);

    // Phase 2 with exact token and approved inputs
    const phase2Result = await postComment(
      {
        pageId: '2818058',
        pageTitle: 'Payments API Reference',
        commentBody: secretComment,
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );

    assert.match(phase2Result, /Comment posted successfully/);
    assert.match(phase2Result, /Comment ID: 998877/);
    assert.equal(harness.postCalls.length, 1);
    assert.equal(harness.store.size, 0);

    // Verify ADF body keeps angle brackets as literal text
    const postedAdf = JSON.parse(harness.postCalls[0].body.value);
    assert.equal(harness.postCalls[0].body.representation, 'atlas_doc_format');
    assert.equal(postedAdf.content[0].content[0].text, secretComment);

    // Verify token is deleted BEFORE the Confluence POST call
    const opNames = harness.operations.map((entry) => entry.op);
    const deleteIdx = opNames.indexOf('KVS_DELETE');
    const postIdx = opNames.indexOf('POST_COMMENT');
    assert.notEqual(deleteIdx, -1);
    assert.notEqual(postIdx, -1);
    assert.ok(deleteIdx < postIdx, `Expected KVS_DELETE before POST_COMMENT, got ${opNames.join(' -> ')}`);

    // Replay with the same token must be rejected
    const replayResult = await postComment(
      {
        pageId: '2818058',
        pageTitle: 'Payments API Reference',
        commentBody: secretComment,
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );
    assert.match(replayResult, /not found or has already been used/i);
    assert.equal(harness.postCalls.length, 1);

    // Spy check: neither comment text nor token ever appears in console.log
    for (const line of logSpy.logged) {
      assert.equal(line.includes(secretComment), false, 'Comment text leaked to console.log');
      assert.equal(line.includes('/v1/charges'), false, 'Comment body fragment leaked to console.log');
      assert.equal(line.includes(token), false, 'Confirmation token leaked to console.log');
    }
  } finally {
    logSpy.restore();
  }
});

test('postComment rejects title mismatch in phase 1 without storing or posting', async () => {
  const harness = createFakeHarness({ pageTitle: 'Payments API Reference' });
  const logSpy = spyConsoleLog();

  try {
    const result = await postComment(
      {
        pageId: '2818058',
        pageTitle: 'Webhook Guide',
        commentBody: 'Proposed comment body',
      },
      BASE_CONTEXT,
      harness.deps
    );

    assert.match(result, /Page title mismatch/);
    assert.match(result, /Payments API Reference/);
    assert.match(result, /Nothing was stored or posted/i);
    assert.equal(harness.store.size, 0);
    assert.equal(harness.postCalls.length, 0);
  } finally {
    logSpy.restore();
  }
});

test('postComment rejects mismatched user, pageId, pageTitle, or commentBody in phase 2', async () => {
  const harness = createFakeHarness({ pageTitle: 'Webhook Guide' });
  const logSpy = spyConsoleLog();
  const originalBody = 'Update retries from 5 to 3.';

  try {
    const phase1 = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody: originalBody,
      },
      BASE_CONTEXT,
      harness.deps
    );
    const token = extractToken(phase1);

    // Different user
    const diffUser = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody: originalBody,
        confirmationToken: token,
      },
      { principal: { accountId: 'other-user-999' } },
      harness.deps
    );
    assert.match(diffUser, /does not match the approved preview/i);

    // Different pageId
    const diffPage = await postComment(
      {
        pageId: '9999999',
        pageTitle: 'Webhook Guide',
        commentBody: originalBody,
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );
    assert.match(diffPage, /does not match the approved preview/i);

    // Different pageTitle
    const diffTitle = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'API Guidelines',
        commentBody: originalBody,
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );
    assert.match(diffTitle, /does not match the approved preview/i);

    // Different commentBody
    const diffBody = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody: 'Tampered comment text',
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );
    assert.match(diffBody, /does not match the approved preview/i);

    assert.equal(harness.postCalls.length, 0);
  } finally {
    logSpy.restore();
  }
});

test('postComment rejects expired token and cleans it up without posting', async () => {
  const harness = createFakeHarness({ pageTitle: 'Webhook Guide' });
  const logSpy = spyConsoleLog();
  const commentBody = 'Update retries from 5 to 3.';

  try {
    const phase1 = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody,
      },
      BASE_CONTEXT,
      harness.deps
    );
    const token = extractToken(phase1);

    // Advance past the 10-minute TTL
    harness.advanceTime(10 * 60 * 1000 + 1);

    const expiredResult = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody,
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );

    assert.match(expiredResult, /expired/i);
    assert.equal(harness.postCalls.length, 0);
    assert.equal(harness.store.size, 0);
  } finally {
    logSpy.restore();
  }
});

test('postComment still consumes token when Confluence POST fails so it cannot be replayed', async () => {
  const harness = createFakeHarness({
    pageTitle: 'Webhook Guide',
    postHttpStatus: 500,
  });
  const logSpy = spyConsoleLog();
  const commentBody = 'Update retries from 5 to 3.';

  try {
    const phase1 = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody,
      },
      BASE_CONTEXT,
      harness.deps
    );
    const token = extractToken(phase1);

    const failedPost = await postComment(
      {
        pageId: '2719845',
        pageTitle: 'Webhook Guide',
        commentBody,
        confirmationToken: token,
      },
      BASE_CONTEXT,
      harness.deps
    );

    assert.match(failedPost, /HTTP 500/);
    assert.equal(harness.store.size, 0);

    for (const line of logSpy.logged) {
      assert.equal(line.includes(commentBody), false);
      assert.equal(line.includes(token), false);
    }
  } finally {
    logSpy.restore();
  }
});
