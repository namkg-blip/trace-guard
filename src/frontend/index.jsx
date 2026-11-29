/**
 * Issue panel: shows where this issue sits in the safety trace chain and what is wrong with it.
 * UI Kit only (no HTML elements). All checks come from the resolver, which runs the rule engine.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Lozenge, SectionMessage, Select, Spinner, Stack, Text,
  DynamicTable, Link, Strong, HelperMessage, Label,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const LEVEL_OPTIONS = [
  { label: 'Safety goal', value: 'safety-goal' },
  { label: 'Functional safety requirement', value: 'fsr' },
  { label: 'Technical safety requirement', value: 'tsr' },
  { label: 'Design element', value: 'design' },
  { label: 'Verification test', value: 'test' },
];
const RATING_OPTIONS = ['QM', 'A', 'B', 'C', 'D'].map((r) => ({ label: r === 'QM' ? 'QM' : `ASIL ${r}`, value: r }));
const SOURCE_OPTIONS = [{ label: 'Not decomposed', value: '' }, ...['A', 'B', 'C', 'D'].map((r) => ({ label: `Decomposed from ASIL ${r}`, value: r }))];
const REQUIREMENT_LEVELS = ['safety-goal', 'fsr', 'tsr'];

const SEVERITY_APPEARANCE = { high: 'error', medium: 'warning', low: 'information' };
const RULE_TITLE = {
  'missing-downstream': 'Missing downstream trace',
  orphan: 'Not traced upstream',
  'level-skip': 'Trace skips a level',
  'asil-missing': 'ASIL not set',
  'asil-invalid': 'ASIL not readable',
  'goal-qm': 'Safety goal rated QM',
  'asil-lower-than-parent': 'ASIL lower than parent',
  'decomposition-source': 'Decomposition source mismatch',
  'decomposition-pair': 'Invalid ASIL decomposition',
  suspect: 'Suspect link: parent changed',
  'test-open': 'Test not completed',
  'test-not-passed': 'Test closed without passing',
};

const IssueLink = ({ k }) => <Link href={`/browse/${k}`}>{k}</Link>;

/** "B(D)" -> { rating: 'B', from: 'D' } for the two selects. */
function splitAsil(text) {
  const m = String(text || '').match(/^(QM|[ABCD])(?:\(([ABCD])\))?$/);
  return m ? { rating: m[1], from: m[2] || '' } : { rating: '', from: '' };
}

const ClassificationForm = ({ initialLevel, initialAsil, onSave, onCancel, saving, error }) => {
  const start = splitAsil(initialAsil);
  const [level, setLevel] = useState(LEVEL_OPTIONS.find((o) => o.value === initialLevel) || null);
  const [rating, setRating] = useState(RATING_OPTIONS.find((o) => o.value === start.rating) || null);
  const [source, setSource] = useState(SOURCE_OPTIONS.find((o) => o.value === start.from) || SOURCE_OPTIONS[0]);
  const needsAsil = level && REQUIREMENT_LEVELS.includes(level.value);
  const asilText = rating ? `${rating.value}${source && source.value ? `(${source.value})` : ''}` : '';
  return (
    <Stack space="space.150">
      <Box>
        <Label labelFor="tg-level">Trace level</Label>
        <Select id="tg-level" options={LEVEL_OPTIONS} value={level} onChange={setLevel} placeholder="Choose a level" />
      </Box>
      {needsAsil && (
        <Inline space="space.200">
          <Box>
            <Label labelFor="tg-rating">ASIL</Label>
            <Select id="tg-rating" options={RATING_OPTIONS} value={rating} onChange={setRating} placeholder="Rating" />
          </Box>
          {level.value !== 'safety-goal' && (
            <Box>
              <Label labelFor="tg-source">Decomposition</Label>
              <Select id="tg-source" options={SOURCE_OPTIONS} value={source} onChange={setSource} />
            </Box>
          )}
        </Inline>
      )}
      {needsAsil && (
        <HelperMessage>
          For a decomposed requirement choose its rating and the original ASIL, for example ASIL B decomposed from ASIL D, written B(D).
          Trace Guard checks the notation and the pairing; the independence argument stays with your safety analysis.
        </HelperMessage>
      )}
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={!level || saving} onClick={() => onSave(level.value, needsAsil ? asilText : '')}>
          {saving ? 'Saving...' : 'Save'}
        </Button>
        {onCancel && <Button appearance="subtle" onClick={onCancel}>Cancel</Button>}
      </Inline>
    </Stack>
  );
};

const reviewText = (review) => {
  if (!review) return '';
  if (review.kind === 'reviewed') return `reviewed ${review.at ? review.at.slice(0, 10) : ''}`;
  return 'baseline: first seen';
};

const ChainTable = ({ caption, rows, showReview }) => (
  <DynamicTable
    caption={caption}
    head={{ cells: [
      { key: 'k', content: 'Issue' }, { key: 'l', content: 'Level' }, { key: 'a', content: 'ASIL' }, { key: 's', content: 'Summary' },
      ...(showReview ? [{ key: 'r', content: 'Review' }] : []),
    ] }}
    rows={rows.map((r) => ({
      key: r.key,
      cells: [
        { key: 'k', content: <IssueLink k={r.key} /> },
        { key: 'l', content: r.level },
        { key: 'a', content: r.asil },
        { key: 's', content: r.summary },
        ...(showReview ? [{ key: 'r', content: reviewText(r.review) }] : []),
      ],
    }))}
    emptyView={<Text>None</Text>}
  />
);

const App = () => {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyAck, setBusyAck] = useState(null);

  const run = async (fn, args) => {
    setError(null);
    try {
      setReport(await invoke(fn, args));
      return true;
    } catch (e) {
      setError(e.message || String(e));
      return false;
    }
  };

  useEffect(() => { run('getIssueReport'); }, []);

  const save = async (level, asil) => {
    setSaving(true);
    const ok = await run('saveClassification', { level, asil });
    setSaving(false);
    if (ok) setEditing(false);
  };

  const ack = async (parentKey) => {
    setBusyAck(parentKey);
    await run('acknowledgeLink', { parentKey });
    setBusyAck(null);
  };

  if (!report && !error) return <Spinner label="Checking trace chain" />;
  if (!report) return <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>;

  if (!report.classified || editing) {
    return (
      <Stack space="space.200">
        {!report.classified && <Text>This issue is not part of a safety trace yet. Classify it to include it in Trace Guard checks.</Text>}
        <ClassificationForm
          initialLevel={report.level}
          initialAsil={report.asilRaw}
          onSave={save}
          onCancel={report.classified ? () => setEditing(false) : null}
          saving={saving}
          error={error}
        />
      </Stack>
    );
  }

  const highCount = report.findings.filter((f) => f.severity === 'high').length;
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Lozenge appearance="new">{report.levelLabel}</Lozenge>
        {report.isRequirement && (
          <Lozenge appearance={report.asil === 'not set' ? 'removed' : 'default'}>ASIL {report.asil}</Lozenge>
        )}
        {highCount === 0
          ? <Lozenge appearance="success">No blocking findings</Lozenge>
          : <Lozenge appearance="removed">{highCount} blocking</Lozenge>}
        <Button appearance="subtle" onClick={() => setEditing(true)}>Edit classification</Button>
      </Inline>

      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {report.truncated && <SectionMessage appearance="warning"><Text>Only the first 1000 classified items in this project were checked; some links may be missing.</Text></SectionMessage>}

      {report.findings.map((f, i) => (
        <SectionMessage key={`${f.rule}-${f.key}-${i}`} appearance={SEVERITY_APPEARANCE[f.severity]} title={RULE_TITLE[f.rule] || f.rule}>
          <Text>{f.key === report.issueKey ? '' : `${f.key}: `}{f.message}</Text>
          {f.rule === 'suspect' && f.key === report.issueKey && f.related.map((p) => (
            <Button key={p} onClick={() => ack(p)} isDisabled={busyAck === p}>
              {busyAck === p ? 'Saving...' : `I reviewed this against ${p}`}
            </Button>
          ))}
        </SectionMessage>
      ))}

      <ChainTable caption="Traced from (upstream)" rows={report.upstream} showReview />
      <ChainTable caption="Traced to (downstream)" rows={report.downstream} />

      <Heading size="small">If this issue changes</Heading>
      {report.impact.length === 0
        ? <Text>Nothing is traced below it.</Text>
        : <Text><Strong>{report.impact.length}</Strong> downstream items would need review: {report.impact.map((x) => x.key).join(', ')}</Text>}
      <Text>The project report is in the project's Trace Guard tab (under More if it is hidden).</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
