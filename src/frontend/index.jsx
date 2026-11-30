/**
 * Issue panel: shows where this issue sits in the safety trace chain and what is wrong with it.
 * UI Kit only (no HTML elements). All checks come from the resolver, which runs the rule engine.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Lozenge, SectionMessage, Select, Spinner, Stack, Text,
  DynamicTable, Link, Strong, HelperMessage, Label, User,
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
const RESULT_OPTIONS = [
  { label: 'No result recorded (use the Jira status)', value: '' },
  { label: 'Passed', value: 'pass' },
  { label: 'Failed', value: 'fail' },
];
const REQUIREMENT_LEVELS = ['safety-goal', 'fsr', 'tsr'];
const LEVEL_NAME = Object.fromEntries(LEVEL_OPTIONS.map((o) => [o.value, o.label]));

const SEVERITY_APPEARANCE = { high: 'error', medium: 'warning', low: 'information' };
const RULE_TITLE = {
  'missing-downstream': 'Missing downstream trace',
  orphan: 'Not traced upstream',
  'upstream-outside': 'Traced only outside this project',
  'level-skip': 'Trace skips a level',
  'asil-missing': 'ASIL not set',
  'asil-invalid': 'ASIL not readable',
  'goal-qm': 'Safety goal rated QM',
  'asil-lower-than-parent': 'ASIL lower than parent',
  'decomposition-source': 'Decomposition source mismatch',
  'decomposition-pair': 'Invalid ASIL decomposition',
  'decomposition-notation-lost': 'Decomposition notation dropped',
  'decomposition-shared': 'Decomposed parts share an element',
  suspect: 'Suspect link: parent changed',
  'test-open': 'Test not completed',
  'test-not-passed': 'Test not passed',
  'test-not-specific': 'Test not specific to this requirement',
  'link-direction': 'Link points the wrong way'
};

const IssueLink = ({ k }) => <Link href={`/browse/${k}`}>{k}</Link>;
const KeyList = ({ keys }) => (
  <Inline space="space.050">{keys.map((k) => <IssueLink key={k} k={k} />)}</Inline>
);

/** "B(D)" -> { rating: 'B', from: 'D' } for the two selects. */
function splitAsil(text) {
  const m = String(text || '').match(/^(QM|[ABCD])(?:\(([ABCD])\))?$/);
  return m ? { rating: m[1], from: m[2] || '' } : { rating: '', from: '' };
}

const ClassificationForm = ({ initial, onSave, onRemove, onCancel, saving, error }) => {
  const start = splitAsil(initial.asilRaw);
  const [level, setLevel] = useState(LEVEL_OPTIONS.find((o) => o.value === initial.level) || null);
  const [rating, setRating] = useState(RATING_OPTIONS.find((o) => o.value === start.rating) || null);
  const [source, setSource] = useState(SOURCE_OPTIONS.find((o) => o.value === start.from) || SOURCE_OPTIONS[0]);
  const [result, setResult] = useState(RESULT_OPTIONS.find((o) => o.value === (initial.result || '')) || RESULT_OPTIONS[0]);
  const needsAsil = level && REQUIREMENT_LEVELS.includes(level.value);
  const canDecompose = level && ['fsr', 'tsr'].includes(level.value);
  // A safety goal is never decomposed, so the bracket is only added for FSR and TSR.
  const asilText = rating ? `${rating.value}${canDecompose && source && source.value ? `(${source.value})` : ''}` : '';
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
          {canDecompose && (
            <Box>
              <Label labelFor="tg-source">Decomposition</Label>
              <Select id="tg-source" options={SOURCE_OPTIONS} value={source} onChange={setSource} />
            </Box>
          )}
        </Inline>
      )}
      {needsAsil && canDecompose && (
        <HelperMessage>
          For a decomposed requirement choose its rating and the original ASIL, for example ASIL B decomposed from ASIL D, written B(D).
          Trace Guard checks the notation and the pairing; the independence argument stays with your safety analysis.
        </HelperMessage>
      )}
      {level && level.value === 'test' && (
        <Box>
          <Label labelFor="tg-result">Test result</Label>
          <Select id="tg-result" options={RESULT_OPTIONS} value={result} onChange={setResult} />
        </Box>
      )}
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={!level || saving} onClick={() => onSave(level.value, needsAsil ? asilText : '', result.value)}>
          {saving ? 'Saving...' : 'Save'}
        </Button>
        {onCancel && <Button appearance="subtle" onClick={onCancel}>Cancel</Button>}
        {onRemove && <Button appearance="subtle" onClick={onRemove} isDisabled={saving}>Remove from trace</Button>}
      </Inline>
    </Stack>
  );
};

const ReviewCell = ({ review }) => {
  if (!review) return <Text>none</Text>;
  if (review.kind === 'reviewed') {
    return (
      <Inline space="space.050" alignBlock="center">
        <Text>reviewed {review.at ? review.at.slice(0, 10) : ''} by</Text>
        <User accountId={review.by} />
      </Inline>
    );
  }
  return <Text>first seen, not reviewed</Text>;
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
        ...(showReview ? [{ key: 'r', content: <ReviewCell review={r.review} /> }] : []),
      ],
    }))}
    emptyView={<Text>None</Text>}
  />
);

const describeClass = (c) => (c ? `${LEVEL_NAME[c.level] || c.level}${c.asil ? `, ASIL ${c.asil}` : ''}${c.result ? `, result ${c.result}` : ''}` : 'not in the trace');

const History = ({ history }) => (
  history && history.length > 0 ? (
    <Stack space="space.050">
      <Heading size="xsmall">Classification history</Heading>
      {history.map((h, i) => (
        <Inline key={i} space="space.050" alignBlock="center">
          <Text>{h.at.slice(0, 10)}</Text>
          <User accountId={h.by} />
          <Text>{describeClass(h.from)} to {describeClass(h.to)}</Text>
        </Inline>
      ))}
    </Stack>
  ) : null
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

  const save = async (level, asil, result) => {
    setSaving(true);
    const ok = await run('saveClassification', { level, asil, result });
    setSaving(false);
    if (ok) setEditing(false);
  };

  const remove = async () => {
    setSaving(true);
    const ok = await run('removeClassification');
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

  if (!report.classified && !report.canEdit) {
    return <Text>This issue is not part of a safety trace. Someone who can edit it can classify it for Trace Guard.</Text>;
  }

  if (!report.classified || editing) {
    return (
      <Stack space="space.200">
        {!report.classified && <Text>This issue is not part of a safety trace yet. Classify it to include it in Trace Guard checks.</Text>}
        <ClassificationForm
          initial={report}
          onSave={save}
          onRemove={report.classified ? remove : null}
          onCancel={report.classified ? () => setEditing(false) : null}
          saving={saving}
          error={error}
        />
        <History history={report.history} />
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
        {report.level === 'test' && (
          <Lozenge appearance={report.result === 'pass' ? 'success' : report.result === 'fail' ? 'removed' : 'default'}>
            {report.result ? `Result: ${report.result}` : 'Result: from Jira status'}
          </Lozenge>
        )}
        {highCount === 0
          ? <Lozenge appearance="success">No blocking findings</Lozenge>
          : <Lozenge appearance="removed">{highCount} blocking</Lozenge>}
        {report.canEdit && <Button appearance="subtle" onClick={() => setEditing(true)}>Edit classification</Button>}
      </Inline>

      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {report.truncated && <SectionMessage appearance="warning"><Text>Only the first 1000 classified items in this project were checked; some links may be missing.</Text></SectionMessage>}

      {report.findings.map((f, i) => (
        <SectionMessage key={`${f.rule}-${f.key}-${i}`} appearance={SEVERITY_APPEARANCE[f.severity]} title={RULE_TITLE[f.rule] || f.rule}>
          <Text>{f.key === report.issueKey ? '' : `${f.key}: `}{f.message}</Text>
          {f.related && f.related.length > 0 && <KeyList keys={f.related} />}
          {f.rule === 'suspect' && f.key === report.issueKey && report.canEdit && f.related.map((p) => (
            <Button key={p} onClick={() => ack(p)} isDisabled={busyAck === p}>
              {busyAck === p ? 'Saving...' : `I reviewed this against ${p}`}
            </Button>
          ))}
          {f.rule === 'suspect' && f.key === report.issueKey && !report.canEdit && (
            <Text>Someone who can edit this issue can record the review.</Text>
          )}
        </SectionMessage>
      ))}

      <ChainTable caption="Traced from (upstream)" rows={report.upstream} showReview />
      <ChainTable caption="Traced to (downstream)" rows={report.downstream} />

      <Heading size="small">If this issue changes</Heading>
      {report.impact.length === 0
        ? <Text>Nothing is traced below it.</Text>
        : (
          <Stack space="space.050">
            <Text><Strong>{report.impact.length}</Strong> downstream items would need review:</Text>
            <KeyList keys={report.impact.map((x) => x.key)} />
          </Stack>
        )}
      <History history={report.history} />
      <Text>The project report is in the project's Trace Guard tab (under More if it is hidden).</Text>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
