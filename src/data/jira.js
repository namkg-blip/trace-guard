/**
 * Data layer: reads Jira issues and links and turns them into the engine model.
 *
 * Where Trace Guard keeps its data
 *  - Level and ASIL: an issue entity property "traceguard" ({ level, asil }).
 *    The manifest indexes it, so JQL works: issue.property[traceguard].level = "tsr"
 *  - Links: ordinary Jira issue links of any type. Direction is decided by level
 *    (the higher level is upstream), so teams keep the link types they already use.
 *  - Review baselines for suspect links: Forge key-value storage, one document per project.
 *
 * All product calls use asUser(), so Jira applies the viewer's own permissions.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createHash } from 'crypto';
import { LEVELS, parseAsil } from '../engine/trace.js';

export const PROPERTY_KEY = 'traceguard';
const MAX_ISSUES = 1000;
const ISSUE_FIELDS = ['summary', 'description', 'status', 'resolution', 'issuelinks', 'issuetype', 'project'];

// Link types that never mean "this traces to that". Everything else (relates, implements,
// verifies, custom types) is treated as a trace link.
const NON_TRACE_LINK = /block|duplicat|clone|split/i;

async function jira(method, path, body) {
  const res = await api.asUser().requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Jira ${method} failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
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
    .update(`${summary}\u0000${descriptionText.trim()}\u0000${asilText || ''}`)
    .digest('hex')
    .slice(0, 16);
}

function statusCategory(fields) {
  const key = fields.status && fields.status.statusCategory && fields.status.statusCategory.key;
  return key || 'new';
}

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
    statusCategory: statusCategory(f),
    status: f.status ? f.status.name : '',
    resolution: f.resolution ? f.resolution.name : '',
    versionHash: versionHash(f.summary, description, prop.asil),
  };
}

/** Links between two classified issues; the higher level is the upstream end. */
function toLinks(issues, byKey) {
  const rank = (k) => LEVELS.indexOf(byKey.get(k).level);
  const seen = new Set();
  const links = [];
  for (const issue of issues) {
    for (const l of issue.fields.issuelinks || []) {
      const other = (l.outwardIssue || l.inwardIssue || {}).key;
      if (!other || !byKey.has(other)) continue;
      if (l.type && NON_TRACE_LINK.test(l.type.name || '')) continue;
      let from = issue.key;
      let to = other;
      if (rank(from) === rank(to)) continue; // same-level links are not trace links
      if (rank(from) > rank(to)) [from, to] = [to, from];
      const id = `${from}|${to}`;
      if (seen.has(id)) continue;
      seen.add(id);
      links.push({ from, to, linkType: l.type ? l.type.name : '' });
    }
  }
  return links;
}

const ackStoreKey = (projectKey) => `acks-${projectKey}`;

/**
 * Load the whole trace model for a project.
 *
 * options.createBaselines (default true): links seen for the first time get an automatic
 * baseline { h, auto: true, at } with the parent's current version, so later edits to the
 * parent show up as suspect links. The Rovo actions pass false, so a read-only question
 * never writes to storage.
 *
 * options.overlay: an issue key to read directly. Right after someone classifies an issue,
 * the JQL index can lag a few seconds; reading that issue directly keeps the panel honest.
 */
export async function loadProject(projectKey, options = {}) {
  const { createBaselines = true, overlay = null } = options;
  const { issues, truncated } = await searchClassified(projectKey);
  if (overlay) {
    const direct = await jira('GET', route`/rest/api/3/issue/${overlay}?fields=${ISSUE_FIELDS.join(',')}&properties=${PROPERTY_KEY}`);
    const i = issues.findIndex((x) => x.key === direct.key);
    const prop = direct.properties && direct.properties[PROPERTY_KEY];
    if (i >= 0) issues[i] = direct;
    else if (prop && prop.level) issues.push(direct);
  }
  const nodes = issues.map(toNode).filter((n) => n.level);
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const links = toLinks(issues.filter((i) => byKey.has(i.key)), byKey);

  const acks = (await kvs.get(ackStoreKey(projectKey))) || {};
  if (createBaselines) {
    let changed = false;
    const now = new Date().toISOString();
    for (const l of links) {
      const id = `${l.from}->${l.to}`;
      if (!acks[id]) {
        acks[id] = { h: byKey.get(l.from).versionHash, auto: true, at: now };
        changed = true;
      }
    }
    if (changed) await kvs.set(ackStoreKey(projectKey), acks);
  }
  return { nodes, links, acks, truncated };
}

async function canEdit(issueKey) {
  const res = await jira('GET', route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES`);
  return Boolean(res.permissions && res.permissions.EDIT_ISSUES && res.permissions.EDIT_ISSUES.havePermission);
}

/**
 * Record that a person reviewed child `to` against parent `from` in its current version.
 * Only someone who may edit the child can do this, and only for a real trace link.
 * The record keeps who and when, so the review is auditable.
 */
export async function acknowledge(projectKey, from, to, accountId) {
  if (!(await canEdit(to))) throw new Error(`You need permission to edit ${to} to record a review.`);
  const model = await loadProject(projectKey);
  if (!model.links.some((l) => l.from === from && l.to === to)) {
    throw new Error(`${from} is not traced directly above ${to}.`);
  }
  const parent = model.nodes.find((n) => n.key === from);
  const acks = (await kvs.get(ackStoreKey(projectKey))) || {};
  acks[`${from}->${to}`] = { h: parent.versionHash, by: accountId || 'unknown', at: new Date().toISOString() };
  await kvs.set(ackStoreKey(projectKey), acks);
}

export async function setClassification(issueKey, level, asil) {
  if (!LEVELS.includes(level)) throw new Error(`Unknown level: ${level}`);
  const parsed = parseAsil(asil);
  if (parsed.invalid) throw new Error(`ASIL "${asil}" is not readable. Use QM, A-D, or a decomposition such as B(D).`);
  await jira('PUT', route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY_KEY}`, {
    level,
    asil: parsed.rating ? (parsed.decomposedFrom ? `${parsed.rating}(${parsed.decomposedFrom})` : parsed.rating) : '',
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
  };
}

// ---------- demo data ----------

async function pickIssueType(projectKey) {
  const res = await jira('GET', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const types = (res.issueTypes || res.values || []).filter((t) => !t.subtask);
  // Prefer a standard work item (hierarchy level 0, not an epic), then the Task or Story type
  // in any language, by sorting on the hierarchy level the site reports.
  const standard = types.filter((t) => t.hierarchyLevel === 0);
  const preferred = standard.find((t) => /^(task|story)$/i.test(t.name)) || standard[0]
    || types.find((t) => /^(task|story)$/i.test(t.name)) || types[0];
  if (!preferred) throw new Error('No usable issue type in this project.');
  return preferred.id;
}

async function pickLinkType() {
  const res = await jira('GET', route`/rest/api/3/issueLinkType`);
  const types = res.issueLinkTypes || [];
  const t = types.find((x) => /relates/i.test(x.name)) || types[0];
  if (!t) throw new Error('No issue link types are available on this site.');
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

/**
 * Create a small, fictional safety case in the current project.
 * It contains clean chains and a few deliberate gaps (see demo-spec.js for which rules they trigger).
 */
export async function seedDemo(projectKey, spec) {
  // The JQL index can lag after a seed, so a stored marker also blocks a second click.
  const seededKey = `seeded-${projectKey}`;
  const existing = await searchClassified(projectKey);
  if (existing.issues.length > 0 || (await kvs.get(seededKey))) {
    throw new Error('This project already has Trace Guard items. Demo data is only added to an empty project.');
  }
  await kvs.set(seededKey, { at: new Date().toISOString() });
  const issueTypeId = await pickIssueType(projectKey);
  const linkType = await pickLinkType();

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
      properties: [{ key: PROPERTY_KEY, value: { level: item.level, asil: item.asil || '' } }],
    })),
  });
  if (res.errors && res.errors.length) {
    throw new Error(`Some demo issues could not be created (${JSON.stringify(res.errors).slice(0, 200)}). Please try again in a new, empty project.`);
  }
  const created = {};
  spec.items.forEach((item, i) => { created[item.ref] = res.issues[i].key; });

  // Links and transitions are independent of each other, so run them in parallel.
  await Promise.all([
    ...spec.links.map(([fromRef, toRef]) => jira('POST', route`/rest/api/3/issueLink`, {
      type: { name: linkType },
      outwardIssue: { key: created[fromRef] },
      inwardIssue: { key: created[toRef] },
    })),
    ...spec.items.filter((item) => item.done).map((item) => closeIssue(created[item.ref])),
  ]);
  return created;
}

export const DEMO_MARKER = (projectKey) => `seeded-${projectKey}`;
