/**
 * Project page: trace coverage per safety goal and every finding in the project.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge, ProgressBar, SectionMessage,
  Select, Spinner, Stack, Strong, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const SEVERITY_LOZENGE = { high: 'removed', medium: 'moved', low: 'default' };
const SEVERITY_FILTER = [
  { label: 'All severities', value: 'all' },
  { label: 'High only', value: 'high' },
  { label: 'High and medium', value: 'medium' },
];

const App = () => {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [seeding, setSeeding] = useState(false);
  const [filter, setFilter] = useState(SEVERITY_FILTER[0]);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await invoke('getProjectReport'));
    } catch (e) {
      setError(e.message || String(e));
    }
    setLoading(false);
  };

  useEffect(() => { refresh(); }, []);

  const seed = async () => {
    setSeeding(true);
    setError(null);
    try {
      const { created } = await invoke('loadDemoData');
      // Jira indexes the new issue properties a few seconds after creation.
      // Poll until every created item is visible (up to about 30 seconds) instead of guessing a delay.
      let latest = null;
      for (let i = 0; i < 15; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        latest = await invoke('getProjectReport');
        if (latest.itemCount >= created) break;
      }
      setReport(latest);
      if (latest.itemCount < created) {
        setError(`Created ${created} demo issues; Jira has indexed ${latest.itemCount} so far. Press "Re-run checks" in a moment.`);
      }
    } catch (e) {
      setError(e.message || String(e));
    }
    setSeeding(false);
  };

  if (loading && !report) return <Spinner label="Running trace checks" />;

  if (report && report.itemCount === 0) {
    return (
      <Stack space="space.200">
        {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
        <EmptyState
          header="No items in the safety trace yet"
          description="Classify issues from the Trace Guard panel on any issue, or add a small fictional demo safety case to this project."
          primaryAction={<Button appearance="primary" onClick={seed} isDisabled={seeding}>{seeding ? 'Creating demo issues...' : 'Add demo safety case'}</Button>}
        />
      </Stack>
    );
  }

  if (!report) return <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>;

  const shown = report.findings.filter((f) =>
    filter.value === 'all' || f.severity === 'high' || (filter.value === 'medium' && f.severity === 'medium'));

  return (
    <Stack space="space.300">
      <Inline space="space.200" alignBlock="center" spread="space-between">
        <Text>Safety requirement traceability for this project, checked by deterministic rules.</Text>
        <Button onClick={refresh} isDisabled={loading}>{loading ? 'Checking...' : 'Re-run checks'}</Button>
      </Inline>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {report.truncated && <SectionMessage appearance="warning"><Text>Only the first 1000 classified items were checked.</Text></SectionMessage>}

      <Inline space="space.300">
        <Text><Strong>{report.itemCount}</Strong> items</Text>
        <Text><Strong>{report.linkCount}</Strong> trace links</Text>
        <Lozenge appearance="removed">{report.bySeverity.high} high</Lozenge>
        <Lozenge appearance="moved">{report.bySeverity.medium} medium</Lozenge>
        <Lozenge>{report.bySeverity.low} low</Lozenge>
      </Inline>

      <Heading size="medium">Coverage by safety goal</Heading>
      <Stack space="space.150">
        {report.coverage.map((c) => (
          <Box key={c.key}>
            <Inline space="space.100" alignBlock="center">
              <Link href={`/browse/${c.key}`}>{c.key}</Link>
              <Lozenge>ASIL {c.asil}</Lozenge>
              <Text>{c.summary}</Text>
            </Inline>
            <Text>Traced: {c.clean} of {c.requirements} requirements below this goal have no high findings{c.goalClean ? '' : '; the goal itself has a high finding'}.</Text>
            <ProgressBar value={c.requirements ? c.clean / c.requirements : 0} appearance={c.clean === c.requirements && c.goalClean ? 'success' : 'default'} />
            <Text>Verified: {c.testsPassed} of {c.tests} verification tests below this goal are completed.</Text>
            <ProgressBar value={c.tests ? c.testsPassed / c.tests : 0} appearance={c.tests > 0 && c.testsPassed === c.tests ? 'success' : 'default'} />
          </Box>
        ))}
      </Stack>

      <Inline space="space.200" alignBlock="center" spread="space-between">
        <Heading size="medium">Findings</Heading>
        <Box xcss={{ width: '220px' }}>
          <Select options={SEVERITY_FILTER} value={filter} onChange={setFilter} />
        </Box>
      </Inline>
      <DynamicTable
        head={{ cells: [
          { key: 'sev', content: 'Severity' }, { key: 'issue', content: 'Issue' }, { key: 'level', content: 'Level' },
          { key: 'msg', content: 'Finding' }, { key: 'rel', content: 'Related' },
        ] }}
        rows={shown.map((f, i) => ({
          key: `${f.rule}-${f.key}-${i}`,
          cells: [
            { key: 'sev', content: <Lozenge appearance={SEVERITY_LOZENGE[f.severity]}>{f.severity}</Lozenge> },
            { key: 'issue', content: <Link href={`/browse/${f.key}`}>{f.key}</Link> },
            { key: 'level', content: f.level },
            { key: 'msg', content: f.message },
            { key: 'rel', content: (f.related || []).join(', ') },
          ],
        }))}
        rowsPerPage={20}
        emptyView={<Text>No findings. Every requirement is traced and consistent.</Text>}
      />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
