/**
 * Data layer: reads Jira issues and links and turns them into the engine model.
 *
 * Where Trace Guard keeps its data
 *  - Level, ASIL and (for tests) result: an issue entity property "traceguard"
 *    ({ level, asil, result }). The manifest indexes it, so JQL works:
 *    issue.property[traceguard].level = "tsr"
 *  - Links: ordinary Jira issue links. By default only link types whose name means a trace
 *    relation count (Relates, verifies, implements, ...); blocks, duplicates, clones and splits
 *    never do. A project can choose its own trace link types. Direction is decided by level
 *    (the higher level is upstream).
 *  - Forge key-value storage, one key per record so concurrent users never overwrite each other:
 *      ack:<project>:<parent>:<child>   review baseline of one trace link
 *      cls:<issue>                      classification history of one issue
 *      cfg:<project>                    project settings (trace link types)
 *      seeded-<project>                 demo data marker
 *
 * All product calls from the UI and Rovo use asUser(), so Jira applies the viewer's own
 * permissions. The issue-updated trigger has no user and reads as the app.
 */
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { createHash } from 'crypto';
import { LEVELS, parseAsil } from '../engine/trace.js';

export const PROPERTY_KEY = 'traceguard';
const MAX_ISSUES = 1000;
const MAX_NEW_BASELINES = 250;
const ISSUE_FIELDS = ['summary', 'description', 'status', 'resolution', 'issuelinks', 'issuetype', 'project'];
const TEST_RESULTS = ['pass', 'fail', ''];

// Default trace link types, chosen conservatively: only names that mean a trace relation.
// Project and Jira admins can pick other types on the project page.
export const DEFAULT_TRACE_LINK = /\b(relat|trace|verif|implement|satisf|refin|deriv|cover)/i;
// Never trace links, even if a name above would match (for example "is cloned by relates").
export const NON_TRACE_LINK = /block|duplicat|clone|split/i;
const isDefaultTrace = (name) => DEFAULT_TRACE_LINK.test(name || '') && !NON_TRACE_LINK.test(name || '');

async function request(asWho, method, path, body) {
  const res = await asWho.requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`Jira ${method} failed (${res.status}): ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}
const jira = (method, path, body) => request(api.asUser(), method, path, body);
const jiraAsApp = (method, path, body) => request(api.asApp(), method, path, body);

/** Run async jobs a few at a time, to stay well inside Jira's rate limits. */
async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  }
  return out;
}

/** Flatten Atlassian Document Format to plain text (for hashing and for Rovo answers). */
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  const inner = (node.content || []).map(adfToText).join(node.type === 'doc' ? '\n' : '');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? `${inner}\n` : inner;
}

export function versionHash(summary, descriptionText, asilText) {
  return createHash('sha256')
    .update(`${summary}\u0000${(descriptionText || '').trim()}\u0000${asilText || ''}`)
    .digest('hex')
    .slice(0, 16);
}

function statusCategory(fields) {
  const key = fields.status && fields.status.statusCategory && fields.status.statusCategory.key;
  return key || 'new';
}

// ---------- settings ----------

const cfgKey = (projectKey) => `cfg:${projectKey}`;

export async function getSettings(projectKey) {
  return (await kvs.get(cfgKey(projectKey))) || { traceLinkTypes: null, directions: {} };
}

// How a link type's wording maps to the trace direction:
//  'level'   - not directional; the higher level is upstream (default)
//  'outward' - the issue on the outward side ("A <outward wording> B": A) is upstream
//  'inward'  - the issue on the inward side is upstream
export const DIRECTIONS = ['level', 'outward', 'inward'];

/**
 * traceLinkTypes: array of link type names, or null for the default rule.
 * directions: { [linkTypeName]: 'level' | 'outward' | 'inward' }.
 */
export async function saveSettings(projectKey, traceLinkTypes, directions = {}) {
  const clean = {};
  for (const [name, d] of Object.entries(directions || {})) if (DIRECTIONS.includes(d) && d !== 'level') clean[name] = d;
  const value = {
    traceLinkTypes: Array.isArray(traceLinkTypes) && traceLinkTypes.length ? traceLinkTypes : null,
    directions: clean,
  };
  await kvs.set(cfgKey(projectKey), value);
  return value;
}

export async function listLinkTypes() {
  const res = await jira('GET', route`/rest/api/3/issueLinkType`);
  return (res.issueLinkTypes || []).map((t) => ({ name: t.name, inward: t.inward, outward: t.outward, defaultTrace: isDefaultTrace(t.name) }));
}

function linkTypeFilter(settings) {
  if (settings && Array.isArray(settings.traceLinkTypes) && settings.traceLinkTypes.length) {
    const allowed = new Set(settings.traceLinkTypes);
    return (name) => allowed.has(name);
  }
  return isDefaultTrace;
}

// ---------- reading the project ----------

/** Load every classified issue in a project (paginated, capped at MAX_ISSUES). */
async function searchClassified(projectKey) {
  const jql = `project = "${projectKey}" AND issue.property[${PROPERTY_KEY}].level IS NOT EMPTY ORDER BY key ASC`;
  const issues = [];
  let nextPageToken;
  do {
    const page = await jira('POST', route`/rest/api/3/search/jql`, {
      jql,
      fields: ISSUE_FIELDS,
      properties: [PROPERTY_KEY],
      maxResults: 100,
      nextPageToken,
    });
    issues.push(...(page.issues || []));
    nextPageToken = page.nextPageToken;
  } while (nextPageToken && issues.length < MAX_ISSUES);
  return { issues, truncated: Boolean(nextPageToken) };
}

function toNode(issue) {
  const prop = (issue.properties && issue.properties[PROPERTY_KEY]) || {};
  const f = issue.fields;
  const description = adfToText(f.description);
  return {
    key: issue.key,
    id: issue.id,
    summary: f.summary,
    description,
    level: LEVELS.includes(prop.level) ? prop.level : null,
    asilText: prop.asil || '',
    asil: parseAsil(prop.asil),
    result: TEST_RESULTS.includes(prop.result) ? prop.result : '',
    statusCategory: statusCategory(f),
    status: f.status ? f.status.name : '',
    resolution: f.resolution ? f.resolution.name : '',
    versionHash: versionHash(f.summary, description, prop.asil),
    externalLinks: [],
  };
}

const projectOf = (key) => String(key).split('-')[0];

/**
 * Links between two classified issues; the higher level is the upstream end.
 * Links to issues in other projects are recorded on the node (externalLinks), so the
 * engine can say "traced outside this project" instead of "orphan".
 */
function toLinks(issues, byKey, projectKey, isTraceType, directions = {}) {
  const rank = (k) => LEVELS.indexOf(byKey.get(k).level);
  const seen = new Set();
  const links = [];
  for (const issue of issues) {
    const node = byKey.get(issue.key);
    for (const l of issue.fields.issuelinks || []) {
      const other = (l.outwardIssue || l.inwardIssue || {}).key;
      if (!other) continue;
      if (l.type && !isTraceType(l.type.name)) continue;
      if (!byKey.has(other)) {
        if (projectOf(other) !== projectKey && !node.externalLinks.includes(other)) node.externalLinks.push(other);
        continue;
      }
      let from = issue.key;
      let to = other;
      if (rank(from) === rank(to)) continue; // same-level links are not trace links
      // Which end the link wording says is upstream, if the project declared a direction for this type.
      // "issue -[outward]-> other" when Jira gives us l.outwardIssue; otherwise "other -[outward]-> issue".
      const typeName = l.type ? l.type.name : '';
      // A symmetric type ("relates to" both ways) has no direction to read.
      const symmetric = l.type && l.type.inward === l.type.outward;
      const dir = symmetric ? null : directions[typeName];
      let declaredFrom = null;
      if (dir === 'outward' || dir === 'inward') {
        const outwardSide = l.outwardIssue ? issue.key : other;
        const inwardSide = l.outwardIssue ? other : issue.key;
        declaredFrom = dir === 'outward' ? outwardSide : inwardSide;
      }
      if (rank(from) > rank(to)) [from, to] = [to, from];
      const id = `${from}|${to}`;
      if (seen.has(id)) continue;
      seen.add(id);
      // The graph always follows levels, so the other rules stay meaningful; a link written the
      // other way round from its declared direction is reported as a finding.
      links.push({ from, to, linkType: typeName, reversed: declaredFrom !== null && declaredFrom !== from });
    }
  }
  return links;
}

// ---------- review baselines ----------

const ackPrefix = (projectKey) => `ack:${projectKey}:`;
const ackKey = (projectKey, from, to) => `${ackPrefix(projectKey)}${from}:${to}`;

/** All baselines of a project as { "PARENT->CHILD": baseline }. */
async function loadAcks(projectKey) {
  const acks = {};
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(ackPrefix(projectKey))).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results || []) {
      const [from, to] = r.key.slice(ackPrefix(projectKey).length).split(':');
      acks[`${from}->${to}`] = r.value;
    }
    cursor = page.nextCursor;
  } while (cursor);
  // Baselines written by the first version of the app lived in one document per project.
  const legacy = await kvs.get(`acks-${projectKey}`);
  if (legacy) for (const [k, v] of Object.entries(legacy)) if (!acks[k]) acks[k] = v;
  return acks;
}

/**
 * Load the whole trace model for a project.
 *
 * options.createBaselines (default true): links seen for the first time get an automatic
 * baseline { h, auto: true, at } with the parent's current version. The Rovo actions pass
 * false, so a read-only question never writes to storage.
 *
 * options.overlay: an issue key to read directly. Right after someone classifies an issue,
 * the JQL index can lag a few seconds; reading that issue directly keeps the panel honest.
 */
export async function loadProject(projectKey, options = {}) {
  const { createBaselines = true, overlay = null } = options;
  const [{ issues, truncated }, settings] = await Promise.all([searchClassified(projectKey), getSettings(projectKey)]);
  if (overlay) {
    const direct = await jira('GET', route`/rest/api/3/issue/${overlay}?fields=${ISSUE_FIELDS.join(',')}&properties=${PROPERTY_KEY}`);
    const i = issues.findIndex((x) => x.key === direct.key);
    const prop = direct.properties && direct.properties[PROPERTY_KEY];
    if (i >= 0) issues[i] = direct;
    else if (prop && prop.level) issues.push(direct);
  }
  const nodes = issues.map(toNode).filter((n) => n.level);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const links = toLinks(issues.filter((i) => byKey.has(i.key)), byKey, projectKey, linkTypeFilter(settings), (settings && settings.directions) || {});

  const acks = await loadAcks(projectKey);
  if (createBaselines) {
    const now = new Date().toISOString();
    // At most MAX_NEW_BASELINES writes per request keeps a first open of a large project inside
    // the resolver time limit; the remaining links get their baseline on the next open.
    const missing = links.filter((l) => !acks[`${l.from}->${l.to}`]).slice(0, MAX_NEW_BASELINES);
    await inBatches(missing, 10, async (l) => {
      const value = { h: byKey.get(l.from).versionHash, auto: true, at: now };
      acks[`${l.from}->${l.to}`] = value;
      await kvs.set(ackKey(projectKey, l.from, l.to), value);
    });
  }
  return { nodes, links, acks, truncated, settings };
}

/**
 * One issue and the classified issues linked directly to it, as engine nodes and trace links.
 * Used where the whole project is not needed (saving a classification, recording a review),
 * so those actions read a handful of issues instead of the project.
 */
async function loadNeighbourhood(issueKey) {
  const me = await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=${ISSUE_FIELDS.join(',')}&properties=${PROPERTY_KEY}`);
  const projectKey = me.fields.project.key;
  const settings = await getSettings(projectKey);
  const otherKeys = [...new Set((me.fields.issuelinks || [])
    .map((l) => (l.outwardIssue || l.inwardIssue || {}).key)
    .filter((k) => k && projectOf(k) === projectKey))];
  let others = [];
  if (otherKeys.length) {
    const page = await jira('POST', route`/rest/api/3/search/jql`, {
      jql: `key in (${otherKeys.map((k) => `"${k}"`).join(',')})`,
      fields: ISSUE_FIELDS,
      properties: [PROPERTY_KEY],
      maxResults: 100,
    });
    others = page.issues || [];
  }
  const issues = [me, ...others];
  const nodes = issues.map(toNode).filter((n) => n.level);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const links = byKey.has(issueKey) ? toLinks([me], byKey, projectKey, linkTypeFilter(settings), (settings && settings.directions) || {}) : [];
  return { projectKey, nodes, byKey, links };
}

async function canEditIssue(issueKey) {
  const res = await jira('GET', route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`);
  return Boolean(res.permissions && res.permissions.EDIT_ISSUES && res.permissions.EDIT_ISSUES.havePermission);
}
export { canEditIssue };

/**
 * Record that a person reviewed child `to` against parent `from` in its current version.
 * Only someone who may edit the child can do this, and only for a real trace link.
 * The record keeps who and when, so the review is auditable. One key per link, so two
 * people reviewing different links at the same time never overwrite each other.
 */
export async function acknowledge(projectKey, from, to, accountId) {
  if (!(await canEditIssue(to))) throw new Error(`You need permission to edit ${to} to record a review.`);
  const near = await loadNeighbourhood(to);
  if (!near.links.some((l) => l.from === from && l.to === to)) {
    throw new Error(`${from} is not traced directly above ${to}.`);
  }
  const parent = near.byKey.get(from);
  const at = new Date().toISOString();
  const record = { h: parent.versionHash, by: accountId || 'unknown', at };
  await kvs.set(ackKey(projectKey, from, to), record);
  // Every review is also kept on its own key, so earlier reviews stay auditable.
  await kvs.set(`rev:${projectKey}:${from}:${to}:${at.replace(/[^0-9]/g, '')}`, record);
}

// ---------- classification ----------

// One key per change (cls:<issue>:<timestamp>), so concurrent saves never overwrite each other.
const clsPrefix = (issueKey) => `cls:${issueKey}:`;

export async function getHistory(issueKey, limit = 20) {
  const entries = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(clsPrefix(issueKey))).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    entries.push(...(page.results || []).map((r) => r.value));
    cursor = page.nextCursor;
  } while (cursor);
  // Entries written by an earlier version were kept as one list under cls:<issue>.
  const legacy = await kvs.get(`cls:${issueKey}`);
  if (Array.isArray(legacy)) entries.push(...legacy);
  return entries.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

async function appendHistory(issueKey, entry) {
  const stamp = entry.at.replace(/[^0-9]/g, '');
  await kvs.set(`${clsPrefix(issueKey)}${stamp}${Math.floor(Math.random() * 1000)}`, entry);
}

/** Save level / ASIL / test result and append the change to the issue's classification history. */
export async function setClassification(issueKey, level, asil, result, accountId) {
  if (!LEVELS.includes(level)) throw new Error(`Unknown level: ${level}`);
  const parsed = parseAsil(asil);
  if (parsed.invalid) throw new Error(`ASIL "${asil}" is not readable. Use QM, A-D, or a decomposition such as B(D).`);
  if (level === 'safety-goal' && parsed.decomposedFrom) throw new Error('A safety goal is not decomposed; choose its ASIL without a decomposition.');
  const value = {
    level,
    asil: parsed.rating ? (parsed.decomposedFrom ? `${parsed.rating}(${parsed.decomposedFrom})` : parsed.rating) : '',
    result: level === 'test' && TEST_RESULTS.includes(result) ? result : '',
  };
  if (!(await canEditIssue(issueKey))) throw new Error(`You need permission to edit ${issueKey} to change its classification.`);
  const before = await getIssueBasics(issueKey);
  if (before.level && before.asil !== value.asil) {
    // Make sure every link directly below this issue has a baseline of its current version first,
    // so the ASIL change made here shows up as a suspect link on the children.
    const near = await loadNeighbourhood(issueKey);
    const me = near.byKey.get(issueKey);
    const now = new Date().toISOString();
    await inBatches(near.links.filter((l) => l.from === issueKey), 10, async (l) => {
      const key = ackKey(near.projectKey, l.from, l.to);
      if (!(await kvs.get(key))) await kvs.set(key, { h: me.versionHash, auto: true, at: now });
    });
  }
  await jira('PUT', route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, value);
  if (before.level && before.level !== level) {
    // A new level changes which way the links point. Old baselines are not deleted silently:
    // they are marked so every link around this issue shows as needing review.
    await markBaselinesChanged(before.projectKey, issueKey);
  }
  await appendHistory(issueKey, {
    by: accountId || 'unknown',
    at: new Date().toISOString(),
    from: before.level ? { level: before.level, asil: before.asil, result: before.result } : null,
    to: value,
  });
}

/** Take an issue out of the trace (deletes its property; history keeps the removal). */
export async function removeClassification(issueKey, accountId) {
  if (!(await canEditIssue(issueKey))) throw new Error(`You need permission to edit ${issueKey} to remove it from the trace.`);
  const before = await getIssueBasics(issueKey);
  await jira('DELETE', route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`);
  await appendHistory(issueKey, { by: accountId || 'unknown', at: new Date().toISOString(), from: before.level ? { level: before.level, asil: before.asil, result: before.result } : null, to: null });
  // Links to or from this issue disappear from the trace with it. Their baselines are kept but marked,
  // so if the issue is classified again every link around it starts as "needs review".
  await markBaselinesChanged(before.projectKey, issueKey);
}

async function markBaselinesChanged(projectKey, issueKey) {
  const acks = await loadAcks(projectKey);
  const ids = Object.keys(acks).filter((id) => id.split('->').includes(issueKey));
  const now = new Date().toISOString();
  await inBatches(ids, 10, (id) => {
    const [from, to] = id.split('->');
    const old = typeof acks[id] === 'object' ? acks[id] : { h: acks[id] };
    return kvs.set(ackKey(projectKey, from, to), { h: 'classification-changed', auto: true, at: now, previous: old });
  });
}

export async function getIssueBasics(issueKey) {
  const issue = await jira('GET', route`/rest/api/3/issue/${issueKey}?fields=summary,project&properties=${PROPERTY_KEY}`);
  const prop = (issue.properties && issue.properties[PROPERTY_KEY]) || {};
  return {
    key: issue.key,
    projectKey: issue.fields.project.key,
    level: prop.level || null,
    asil: prop.asil || '',
    result: prop.result || '',
  };
}

// ---------- trigger: parent changed before anyone looked ----------

/**
 * Called by the avi:jira:updated:issue trigger. If a classified issue's summary or description
 * changes and a trace link below it has no baseline yet (nobody has opened Trace Guard since the
 * link was made), store a baseline that cannot match, so the child shows as suspect.
 * Runs as the app, because triggers have no user. It only reads issue properties and links.
 */
export async function onIssueUpdated(event) {
  const items = (event.changelog && event.changelog.items) || [];
  if (!items.some((it) => ['summary', 'description'].includes(String(it.field).toLowerCase()))) return;
  const key = event.issue && event.issue.key;
  if (!key) return;
  const issue = await jiraAsApp('GET', route`/rest/api/3/issue/${key}?fields=issuelinks,project&properties=${PROPERTY_KEY}`);
  const prop = issue.properties && issue.properties[PROPERTY_KEY];
  if (!prop || !LEVELS.includes(prop.level)) return;
  const projectKey = issue.fields.project.key;
  const settings = await getSettings(projectKey);
  const isTraceType = linkTypeFilter(settings);
  const myRank = LEVELS.indexOf(prop.level);
  const others = (issue.fields.issuelinks || [])
    .filter((l) => !l.type || isTraceType(l.type.name))
    .map((l) => (l.outwardIssue || l.inwardIssue || {}).key)
    .filter((k) => k && projectOf(k) === projectKey);
  await inBatches([...new Set(others)], 5, async (child) => {
    const existing = await kvs.get(ackKey(projectKey, key, child));
    if (existing) return; // the normal hash comparison already covers it
    const c = await jiraAsApp('GET', route`/rest/api/3/issue/${child}?fields=issuetype&properties=${PROPERTY_KEY}`);
    const cp = c.properties && c.properties[PROPERTY_KEY];
    if (!cp || LEVELS.indexOf(cp.level) <= myRank) return; // not below this issue
    await kvs.set(ackKey(projectKey, key, child), { h: 'changed-before-first-baseline', auto: true, at: new Date().toISOString() });
  });
}

// ---------- demo data ----------

async function pickIssueType(projectKey) {
  const res = await jira('GET', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const types = (res.issueTypes || res.values || []).filter((t) => !t.subtask);
  // Prefer a standard work item (hierarchy level 0, not an epic), then Task or Story by name.
  const standard = types.filter((t) => t.hierarchyLevel === 0);
  const preferred = standard.find((t) => /^(task|story)$/i.test(t.name)) || standard[0]
    || types.find((t) => /^(task|story)$/i.test(t.name)) || types[0];
  if (!preferred) throw new Error('No usable issue type in this project.');
  return preferred.id;
}

async function pickLinkType(projectKey) {
  const res = await jira('GET', route`/rest/api/3/issueLinkType`);
  const isTraceType = linkTypeFilter(await getSettings(projectKey));
  const usable = (res.issueLinkTypes || []).filter((x) => isTraceType(x.name));
  const t = usable.find((x) => /relates/i.test(x.name)) || usable[0];
  if (!t) throw new Error('No issue link type on this site counts as a trace link. Check the Trace Guard link type setting.');
  return t.name;
}

const adf = (text) => ({
  type: 'doc', version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function closeIssue(key) {
  const res = await jira('GET', route`/rest/api/3/issue/${key}/transitions`);
  const t = (res.transitions || []).find((x) => x.to && x.to.statusCategory && x.to.statusCategory.key === 'done');
  if (t) await jira('POST', route`/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } });
}

export const DEMO_MARKER = (projectKey) => `seeded-${projectKey}`;

/**
 * Create a small, fictional safety case in the current project.
 * It contains clean chains and a few deliberate gaps (see demo-spec.js for which rules they trigger).
 */
export async function seedDemo(projectKey, spec) {
  const marker = DEMO_MARKER(projectKey);
  // The JQL index can lag after a seed, so a stored marker also blocks a second click.
  const existing = await searchClassified(projectKey);
  const any = await jira('POST', route`/rest/api/3/search/jql`, { jql: `project = "${projectKey}"`, fields: ['summary'], maxResults: 1 });
  if (existing.issues.length > 0 || (any.issues || []).length > 0 || (await kvs.get(marker))) {
    throw new Error('Demo data is only added to a project with no issues. Create a new, empty project to try it.');
  }
  await kvs.set(marker, { at: new Date().toISOString(), state: 'running' });
  try {
    const issueTypeId = await pickIssueType(projectKey);
    const linkType = await pickLinkType(projectKey);

    // One bulk call creates every issue with its Trace Guard property already set,
    // which keeps the whole seed well inside the 25 second resolver limit.
    const res = await jira('POST', route`/rest/api/3/issue/bulk`, {
      issueUpdates: spec.items.map((item) => ({
        fields: {
          project: { key: projectKey },
          issuetype: { id: issueTypeId },
          summary: item.summary,
          description: adf(item.description),
        },
        properties: [{ key: PROPERTY_KEY, value: { level: item.level, asil: item.asil || '', result: item.result || '' } }],
      })),
    });
    if (res.errors && res.errors.length) {
      throw new Error(`Some demo issues could not be created (${JSON.stringify(res.errors).slice(0, 200)}).`);
    }
    const created = {};
    spec.items.forEach((item, i) => { created[item.ref] = res.issues[i].key; });

    // Links and transitions, a few at a time.
    await inBatches(spec.links, 6, ([fromRef, toRef]) => jira('POST', route`/rest/api/3/issueLink`, {
      type: { name: linkType },
      outwardIssue: { key: created[fromRef] },
      inwardIssue: { key: created[toRef] },
    }));
    await inBatches(spec.items.filter((item) => item.done), 3, (item) => closeIssue(created[item.ref]));
    await kvs.set(marker, { at: new Date().toISOString(), state: 'done' });
    return created;
  } catch (e) {
    // Without issues the marker would block the button forever, so remove it if nothing was made.
    const after = await searchClassified(projectKey).catch(() => ({ issues: [] }));
    if (after.issues.length === 0) await kvs.delete(marker);
    throw new Error(`${e.message} If some demo issues were created, please try again in a new, empty project.`);
  }
}
