/**
 * Resolvers called from the UI Kit frontends with invoke().
 * The extension context tells us which issue or project the user is looking at,
 * so the frontend never sends keys that could point at another project.
 */
import Resolver from '@forge/resolver';
import api, { route } from '@forge/api';
import { projectReport, issueReport } from '../service.js';
import {
  acknowledge, setClassification, removeClassification, seedDemo, getIssueBasics,
  getSettings, saveSettings, listLinkTypes,
} from '../data/jira.js';
import { DEMO_SPEC } from '../data/demo-spec.js';

const resolver = new Resolver();

const issueKeyOf = (req) => req.context.extension.issue.key;
const projectKeyOf = (req) => req.context.extension.project.key;
const PANEL = { withPermissions: true, withHistory: true };

async function isProjectAdmin(projectKey) {
  // Project administrators and Jira administrators may change project settings.
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS,ADMINISTER`, { headers: { Accept: 'application/json' } });
  const p = (await res.json()).permissions || {};
  return Boolean((p.ADMINISTER_PROJECTS && p.ADMINISTER_PROJECTS.havePermission) || (p.ADMINISTER && p.ADMINISTER.havePermission));
}

resolver.define('getIssueReport', async (req) => issueReport(issueKeyOf(req), PANEL));

resolver.define('saveClassification', async (req) => {
  const { level, asil, result } = req.payload;
  await setClassification(issueKeyOf(req), level, asil, result, req.context.accountId);
  return issueReport(issueKeyOf(req), PANEL);
});

resolver.define('removeClassification', async (req) => {
  await removeClassification(issueKeyOf(req), req.context.accountId);
  return issueReport(issueKeyOf(req), PANEL);
});

resolver.define('acknowledgeLink', async (req) => {
  const issueKey = issueKeyOf(req);
  const { parentKey } = req.payload;
  const basics = await getIssueBasics(issueKey);
  await acknowledge(basics.projectKey, parentKey, issueKey, req.context.accountId);
  return issueReport(issueKey, PANEL);
});

resolver.define('getProjectReport', async (req) => projectReport(projectKeyOf(req)));

resolver.define('loadDemoData', async (req) => {
  const projectKey = projectKeyOf(req);
  const created = await seedDemo(projectKey, DEMO_SPEC);
  // The JQL index on the new properties can lag a few seconds, so the page re-runs the report itself.
  return { created: Object.keys(created).length };
});

resolver.define('getLinkSettings', async (req) => {
  const projectKey = projectKeyOf(req);
  const [settings, types, admin] = await Promise.all([getSettings(projectKey), listLinkTypes(), isProjectAdmin(projectKey)]);
  return { settings, types, canChange: admin };
});

resolver.define('saveLinkSettings', async (req) => {
  const projectKey = projectKeyOf(req);
  if (!(await isProjectAdmin(projectKey))) throw new Error('Only project or Jira administrators can change which link types count as trace links.');
  return saveSettings(projectKey, req.payload.traceLinkTypes, req.payload.directions);
});

export const handler = resolver.getDefinitions();
