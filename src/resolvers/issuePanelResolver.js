/**
 * Backend resolver for the Doc Drift Jira Issue Panel (`jira:issuePanel`).
 *
 * Reuses `fetchRelatedPagesForIssue` so the issue panel and Rovo action share
 * one discovery pipeline without duplicating Confluence search or URL logic.
 */

import Resolver from '@forge/resolver';
import { fetchRelatedPagesForIssue } from '../actions/findRelatedPages.js';

const MAX_PANEL_PAGES = 5;
const resolver = new Resolver();

/**
 * Resolves related Confluence pages for the currently open Jira issue.
 * Strips full page body content before returning metadata to the UI Kit frontend.
 */
resolver.define('getRelatedDocs', async (req) => {
  const issueKey = req?.context?.extension?.issue?.key || req?.payload?.issueKey || '';
  const result = await fetchRelatedPagesForIssue(issueKey);

  if (!result.ok) {
    return {
      ok: false,
      error: result.error,
    };
  }

  const pages = result.pages.slice(0, MAX_PANEL_PAGES).map((page) => ({
    pageId: page.pageId,
    title: page.title,
    url: page.url,
    space: page.space,
    lastUpdated: page.lastUpdated,
    sources: typeof page.sources === 'string'
      ? page.sources.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
  }));

  return {
    ok: true,
    issueKey: result.issueKey,
    totalFound: result.pages.length,
    pages,
    usedSpaceHints: result.usedSpaceHints,
    searchTerms: result.searchTerms,
  };
});

export const issuePanelResolver = resolver.getDefinitions();
