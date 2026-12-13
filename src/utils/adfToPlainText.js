/**
 * Shared utility for converting Atlassian Document Format (ADF) JSON into
 * compact, readable plain text.
 *
 * Jira Cloud REST API v3 (issue descriptions and comments) and Confluence Cloud
 * REST API v2 (when requesting `body-format=atlas_doc_format`) both return
 * rich text as an ADF JSON tree instead of plain strings. Rovo agents reason
 * much better over clean plain text than deeply nested JSON nodes.
 */

/**
 * Normalizes an input that may be an ADF object, a JSON-encoded ADF string,
 * or already plain text.
 *
 * @param {unknown} adfInput - ADF document object, JSON string, or plain text.
 * @returns {object|string|null} Parsed ADF node, plain string, or null if empty.
 */
function normalizeAdfInput(adfInput) {
  if (adfInput === null || adfInput === undefined) {
    return null;
  }

  // Confluence v2 `atlas_doc_format` often delivers the ADF document as a
  // serialized JSON string, whereas Jira v3 returns a parsed object.
  if (typeof adfInput === 'string') {
    const trimmed = adfInput.trim();
    if (!trimmed) {
      return null;
    }

    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        // Not valid JSON; treat it as ordinary plain text.
        return trimmed;
      }
    }

    return trimmed;
  }

  if (typeof adfInput === 'object') {
    return adfInput;
  }

  return String(adfInput);
}

/**
 * Recursively extracts text from an array of child ADF nodes.
 *
 * @param {Array<object>} children - Child ADF nodes.
 * @param {string} separator - String inserted between rendered children.
 * @returns {string} Combined text from all child nodes.
 */
function extractChildren(children, separator = '') {
  if (!Array.isArray(children) || children.length === 0) {
    return '';
  }

  return children
    .map((child) => extractNodeText(child))
    .filter((part) => part !== '')
    .join(separator);
}

/**
 * Converts a single ADF node into plain text based on its node `type`.
 *
 * @param {object} node - A single ADF node.
 * @returns {string} Plain-text representation of the node.
 */
function extractNodeText(node) {
  if (!node || typeof node !== 'object') {
    return '';
  }

  switch (node.type) {
    case 'text':
      return node.text || '';

    case 'hardBreak':
      return '\n';

    case 'rule':
      return '---';

    case 'mention':
      // Mention nodes typically store `@displayName` in `attrs.text`.
      return node.attrs?.text || (node.attrs?.id ? `@${node.attrs.id}` : '@user');

    case 'emoji':
      return node.attrs?.text || node.attrs?.shortName || '';

    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return node.attrs?.url || '';

    case 'status':
      return node.attrs?.text ? `[${node.attrs.text}]` : '';

    case 'date': {
      // Jira/Confluence ADF date timestamps are epoch milliseconds as strings.
      const ts = Number(node.attrs?.timestamp);
      if (Number.isFinite(ts) && ts > 0) {
        return new Date(ts).toISOString().slice(0, 10);
      }
      return node.attrs?.timestamp ? String(node.attrs.timestamp) : '';
    }

    case 'media':
      return node.attrs?.alt ? `[media: ${node.attrs.alt}]` : '[media]';

    case 'paragraph':
      return extractChildren(node.content, '');

    case 'heading': {
      const level = Number(node.attrs?.level);
      const prefix = Number.isInteger(level) && level >= 1 && level <= 6
        ? `${'#'.repeat(level)} `
        : '';
      const headingText = extractChildren(node.content, '');
      return headingText ? `${prefix}${headingText}` : '';
    }

    case 'codeBlock': {
      const code = extractChildren(node.content, '');
      const lang = node.attrs?.language || '';
      return code ? `\`\`\`${lang}\n${code}\n\`\`\`` : '';
    }

    case 'blockquote': {
      const quote = extractChildren(node.content, '\n');
      if (!quote) {
        return '';
      }
      return quote
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    }

    case 'bulletList':
      return formatList(node.content, false);

    case 'orderedList':
      return formatList(node.content, true, node.attrs?.order || 1);

    case 'listItem':
      return extractChildren(node.content, '\n');

    case 'table':
      return extractChildren(node.content, '\n');

    case 'tableRow': {
      if (!Array.isArray(node.content)) {
        return '';
      }
      const cells = node.content
        .map((cell) => extractChildren(cell.content, ' ').replace(/\s+/g, ' ').trim())
        .filter((cellText) => cellText !== '');
      return cells.join(' | ');
    }

    case 'doc':
    case 'panel':
    case 'expand':
    case 'nestedExpand':
      return extractChildren(node.content, '\n\n');

    default:
      // Gracefully fall back for any other container or leaf node types.
      if (Array.isArray(node.content)) {
        return extractChildren(node.content, '\n');
      }
      return node.text || '';
  }
}

/**
 * Formats an ordered or unordered ADF list into compact plain-text lines.
 *
 * @param {Array<object>} items - `listItem` nodes inside the list.
 * @param {boolean} ordered - Whether to render numbers instead of bullets.
 * @param {number} startIndex - Starting number for ordered lists.
 * @returns {string} Formatted multi-line list string.
 */
function formatList(items, ordered, startIndex = 1) {
  if (!Array.isArray(items) || items.length === 0) {
    return '';
  }

  return items
    .map((item, idx) => {
      const itemText = extractNodeText(item).trim();
      if (!itemText) {
        return '';
      }
      const marker = ordered ? `${startIndex + idx}. ` : '- ';
      // Indent continuation lines of a multi-line list item so nesting stays clear.
      const lines = itemText.split('\n');
      return lines
        .map((line, lineIdx) => (lineIdx === 0 ? `${marker}${line}` : `  ${line}`))
        .join('\n');
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Converts an Atlassian Document Format (ADF) document (or JSON string) into
 * compact plain text.
 *
 * @param {unknown} adfInput - ADF document object, JSON string, or plain string.
 * @param {object} [options] - Formatting options.
 * @param {number} [options.maxLength] - Optional max character count before truncation.
 * @returns {string} Compact plain text, or an empty string if no content exists.
 */
export function adfToPlainText(adfInput, options = {}) {
  const normalized = normalizeAdfInput(adfInput);
  if (!normalized) {
    return '';
  }

  const rawText = typeof normalized === 'string'
    ? normalized
    : extractNodeText(normalized);

  // Collapse runs of 3+ newlines down to a single blank line and trim edges.
  const cleaned = rawText.replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned) {
    return '';
  }

  const { maxLength } = options;
  if (typeof maxLength === 'number' && maxLength > 0 && cleaned.length > maxLength) {
    return `${cleaned.slice(0, maxLength).trimEnd()}... [truncated]`;
  }

  return cleaned;
}
