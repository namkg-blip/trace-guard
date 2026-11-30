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

/** Project admins choose which Jira link types count as trace links. */
const LinkSettings = () => {
  const [data, setData] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [dirs, setDirs] = useState({});
  const [msg, setMsg] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || data) return;
    invoke('getLinkSettings').then((d) => {
      setData(d);
      const current = d.settings.traceLinkTypes;
      const names = current || d.types.filter((t) => t.defaultTrace).map((t) => t.name);
      setChosen(names.map((n) => ({ label: n, value: n })));
      setDirs(d.settings.directions || {});
    }).catch((e) => setMsg(e.message || String(e)));
  }, [open]);
  if (!open) return <Button appearance="subtle" onClick={() => setOpen(true)}>Trace link types</Button>;
  if (!data) return <Spinner label="Loading link types" />;
  const save = async () => {
    if (!chosen || chosen.length === 0) {
      setMsg('Choose at least one link type.');
      return;
    }
    try {
      await invoke('saveLinkSettings', { traceLinkTypes: (chosen || []).map((o) => o.value), directions: dirs });
      setMsg('Saved. Press "Re-run checks" to apply.');
    } catch (e) {
      setMsg(e.message || String(e));
    }
  };
  return (
    <Stack space="space.100">
      <Heading size="small">Trace link types</Heading>
      <Text>Links of the chosen types count as trace links in this project. By default only types whose name means a trace relation count (for example Relates, Verifies, Implements); blocks, duplicates, clones and splits never count.</Text>
      <Select
        isMulti
        options={data.types.map((t) => ({ label: t.name, value: t.name }))}
        value={chosen}
        onChange={(v) => setChosen(v || [])}
        isDisabled={!data.canChange}
      />
      <Text>Direction: by default the higher trace level is the upstream end and the link wording is not read. For directional link types you can say which side of the wording is upstream; links written the other way are then reported.</Text>
      {(chosen || []).map((o) => {
        const t = data.types.find((x) => x.name === o.value) || { inward: '', outward: '' };
        if (t.inward === t.outward) {
          return <Text key={o.value}>{o.value}: reads the same both ways ("{t.outward}"), so the trace levels decide the direction.</Text>;
        }
        const options = [
          { label: 'Not directional (use trace levels)', value: 'level' },
          { label: `Upstream "${t.outward}" downstream`, value: 'outward' },
          { label: `Upstream "${t.inward}" downstream`, value: 'inward' },
        ];
        return (
          <Inline key={o.value} space="space.100" alignBlock="center">
            <Text>{o.value}</Text>
            <Box xcss={{ width: '320px' }}>
              <Select
                options={options}
                value={options.find((x) => x.value === (dirs[o.value] || 'level'))}
                onChange={(v) => setDirs({ ...dirs, [o.value]: v.value })}
                isDisabled={!data.canChange}
              />
            </Box>
          </Inline>
        );
      })}
      {data.canChange
        ? <Button onClick={save}>Save link types</Button>
        : <Text>Only project or Jira administrators can change this.</Text>}
      {msg && <Text>{msg}</Text>}
    </Stack>
  );
};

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
        <Text>{report.linksReviewedByPerson} of {report.linkCount} links reviewed by a person</Text>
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
            <Text>
              Verified: {c.tsrsVerified} of {c.tsrs} technical safety requirements below this goal have a test with a recorded pass
              {c.tsrsVerifiedWithFindings ? ` (${c.tsrsVerifiedWithFindings} of them still have high findings)` : ''}
              {c.tsrsNeedReverification ? `; ${c.tsrsNeedReverification} need re-verification because they changed after their test passed` : ''}
              {c.tsrsCompletedNoResult ? `; ${c.tsrsCompletedNoResult} more have a test that is done in Jira but has no recorded result` : ''}.
            </Text>
            <ProgressBar value={c.tsrs ? c.tsrsVerified / c.tsrs : 0} appearance={c.tsrs > 0 && c.tsrsVerified === c.tsrs && !c.tsrsVerifiedWithFindings ? 'success' : 'default'} />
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
          { key: 'rank', content: '#' }, { key: 'sev', content: 'Severity' }, { key: 'issue', content: 'Issue' }, { key: 'level', content: 'Level' },
          { key: 'msg', content: 'Finding' }, { key: 'rel', content: 'Related' },
        ] }}
        rows={shown.map((f, i) => ({
          key: `${f.rule}-${f.key}-${i}`,
          cells: [
            { key: 'rank', content: String(f.rank) },
            { key: 'sev', content: <Lozenge appearance={SEVERITY_LOZENGE[f.severity]}>{f.severity}</Lozenge> },
            { key: 'issue', content: <Link href={`/browse/${f.key}`}>{f.key}</Link> },
            { key: 'level', content: f.level },
            { key: 'msg', content: f.message },
            { key: 'rel', content: <Inline space="space.050">{(f.related || []).map((k) => <Link key={k} href={`/browse/${k}`}>{k}</Link>)}</Inline> },
          ],
        }))}
        rowsPerPage={20}
        emptyView={<Text>No findings from the Trace Guard rules. Check the verified measure above for test evidence.</Text>}
      />
      <Text>Findings are numbered in the order to fix them: severity, then the highest ASIL of the safety goal above, then issue key.</Text>
      <LinkSettings />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
