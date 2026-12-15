import test from 'node:test';
import assert from 'node:assert/strict';
import { adfToPlainText } from '../src/utils/adfToPlainText.js';
import { plainTextToAdf } from '../src/actions/postComment.js';

test('adfToPlainText converts representative ADF nodes into clean plain text', () => {
  const adfDoc = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: 'API Limits' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Contact ' },
          { type: 'mention', attrs: { id: 'u1', text: '@Alice' } },
          { type: 'text', text: ' at ' },
          { type: 'inlineCard', attrs: { url: 'https://one-atlas-ivee.atlassian.net/wiki' } },
        ],
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'First item' }] },
            ],
          },
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Second item' }] },
            ],
          },
        ],
      },
      {
        type: 'orderedList',
        attrs: { order: 1 },
        content: [
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Step one' }] },
            ],
          },
        ],
      },
      {
        type: 'blockquote',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Quoted note' }] },
        ],
      },
      {
        type: 'codeBlock',
        attrs: { language: 'json' },
        content: [{ type: 'text', text: '{"limit": 500}' }],
      },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Endpoint' }] }] },
              { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Status' }] }] },
            ],
          },
          {
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '/v1/payments' }] }] },
              { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'status', attrs: { text: 'ACTIVE' } }] }] },
            ],
          },
        ],
      },
    ],
  };

  const text = adfToPlainText(JSON.stringify(adfDoc));
  assert.match(text, /## API Limits/);
  assert.match(text, /Contact @Alice at https:\/\/one-atlas-ivee\.atlassian\.net\/wiki/);
  assert.match(text, /- First item\n- Second item/);
  assert.match(text, /1\. Step one/);
  assert.match(text, /> Quoted note/);
  assert.match(text, /```json\n\{"limit": 500\}\n```/);
  assert.match(text, /Endpoint \| Status\n\/v1\/payments \| \[ACTIVE\]/);
});

test('adfToPlainText preserves literal angle brackets and respects maxLength', () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: '<script>alert("xss")</script> and more text' }],
      },
    ],
  };

  assert.equal(adfToPlainText(doc), '<script>alert("xss")</script> and more text');
  assert.equal(adfToPlainText(doc, { maxLength: 15 }), '<script>alert("... [truncated]');
  assert.equal(adfToPlainText(null), '');
});

test('plainTextToAdf builds safe ADF paragraphs and hardBreaks with no HTML interpretation', () => {
  const input = 'Line 1 <script>alert(1)</script>\nLine 2 & <b>bold</b>\n\nSecond paragraph';
  const adf = plainTextToAdf(input);

  assert.equal(adf.type, 'doc');
  assert.equal(adf.version, 1);
  assert.equal(adf.content.length, 2);

  assert.deepEqual(adf.content[0], {
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Line 1 <script>alert(1)</script>' },
      { type: 'hardBreak' },
      { type: 'text', text: 'Line 2 & <b>bold</b>' },
    ],
  });

  assert.deepEqual(adf.content[1], {
    type: 'paragraph',
    content: [{ type: 'text', text: 'Second paragraph' }],
  });
});
