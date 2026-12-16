/**
 * Entry point for Doc Drift Forge functions.
 *
 * Each handler referenced in `manifest.yml` (`handler: index.<exportName>`)
 * is re-exported from here so action implementations stay modular under `src/actions/`.
 */

export { getIssueContext } from './actions/getIssueContext.js';
export { findRelatedPages } from './actions/findRelatedPages.js';
export { postComment } from './actions/postComment.js';
export { issuePanelResolver } from './resolvers/issuePanelResolver.js';
