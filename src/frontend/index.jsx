/**
 * UI Kit frontend for the Doc Drift Jira Issue Panel (`jira:issuePanel`).
 *
 * Uses strictly `@forge/react` components and `@forge/bridge` (`invoke`, `rovo`)
 * to preview candidate Confluence pages for the current issue and launch the
 * Doc Drift Rovo agent directly in the Rovo sidebar.
 */

import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Heading,
  Inline,
  Link,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const SOURCE_BADGES = {
  remote_link: { label: 'Linked', appearance: 'success' },
  cql_precise: { label: 'Exact match', appearance: 'discovery' },
  space_sweep: { label: 'Recent in space', appearance: 'information' },
  cql_broad: { label: 'Text match', appearance: 'neutral' },
  user_input: { label: 'Provided', appearance: 'success' },
};

/**
 * Renders the Doc Drift panel inside a Jira issue view.
 */
const IssuePanelApp = () => {
  const context = useProductContext();
  const issueKey = context?.extension?.issue?.key || '';

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openingRovo, setOpeningRovo] = useState(false);
  const [rovoError, setRovoError] = useState('');

  const loadRelatedDocs = useCallback(async (targetKey) => {
    if (!targetKey) {
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await invoke('getRelatedDocs', { issueKey: targetKey });
      if (!response?.ok) {
        setError(response?.error || 'Could not load related Confluence pages.');
        setData(null);
      } else {
        setData(response);
      }
    } catch (err) {
      setError(err?.message || 'Unexpected error loading related Confluence pages.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (issueKey) {
      loadRelatedDocs(issueKey);
    }
  }, [issueKey, loadRelatedDocs]);

  const handleCheckInRovo = async () => {
    if (!issueKey) {
      return;
    }
    setOpeningRovo(true);
    setRovoError('');
    try {
      await rovo.open({
        type: 'forge',
        agentName: 'Doc Drift',
        agentKey: 'doc-drift-agent',
        prompt: `Check ${issueKey} for documentation drift`,
      });
    } catch (err) {
      setRovoError(
        err?.message || 'Unable to open Rovo Chat automatically. Open Rovo from the sidebar and select Doc Drift.'
      );
    } finally {
      setOpeningRovo(false);
    }
  };

  if (!issueKey) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" />
        <Text>Loading issue context...</Text>
      </Inline>
    );
  }

  return (
    <Stack space="space.150">
      <Inline space="space.100" spread="space-between" alignBlock="center" shouldWrap={true}>
        <Text>
          Compare {issueKey} against related Confluence docs with Doc Drift.
        </Text>
        <Inline space="space.100">
          <Button
            appearance="subtle"
            isDisabled={loading}
            onClick={() => loadRelatedDocs(issueKey)}
          >
            Refresh
          </Button>
          <Button
            appearance="primary"
            isDisabled={openingRovo}
            onClick={handleCheckInRovo}
          >
            {openingRovo ? 'Opening Rovo...' : 'Check Doc Drift in Rovo'}
          </Button>
        </Inline>
      </Inline>

      {rovoError ? (
        <SectionMessage appearance="warning">
          <Text>{rovoError}</Text>
        </SectionMessage>
      ) : null}

      {loading ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>Discovering related Confluence pages...</Text>
        </Inline>
      ) : null}

      {!loading && error ? (
        <SectionMessage appearance="warning">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {!loading && !error && data && data.pages.length === 0 ? (
        <Text>
          No candidate Confluence pages matched automatically. Open Doc Drift in Rovo and paste a specific page URL to check it.
        </Text>
      ) : null}

      {!loading && !error && data && data.pages.length > 0 ? (
        <Stack space="space.100">
          <Heading as="h4" size="small">
            Candidate Confluence Pages ({data.pages.length}
            {data.totalFound > data.pages.length ? ` of ${data.totalFound}` : ''})
          </Heading>
          {data.pages.map((page) => (
            <Box key={page.pageId} padding="space.050">
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center" shouldWrap={true}>
                  {page.url ? (
                    <Text>
                      <Link href={page.url} openNewTab={true}>
                        {page.title}
                      </Link>
                    </Text>
                  ) : (
                    <Text weight="bold">{page.title}</Text>
                  )}
                  {page.sources.map((src) => {
                    const badge = SOURCE_BADGES[src] || { label: src, appearance: 'neutral' };
                    return (
                      <Lozenge key={src} appearance={badge.appearance}>
                        {badge.label}
                      </Lozenge>
                    );
                  })}
                </Inline>
                <Text>
                  Space: {page.space} · Updated: {page.lastUpdated} · Page ID: {page.pageId}
                </Text>
              </Stack>
            </Box>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>
);
