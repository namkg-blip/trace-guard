/**
 * Resolvers called from the UI Kit frontends with invoke().
 * The extension context tells us which issue or project the user is looking at,
 * so the frontend never sends keys that could point at another project.
 */
import Resolver from '@forge/resolver';
import { projectReport, issueReport } from '../service.js';
import { acknowledge, setClassification, seedDemo, getIssueBasics } from '../data/jira.js';
import { DEMO_SPEC } from '../data/demo-spec.js';

const resolver = new Resolver();

const issueKeyOf = (req) => req.context.extension.issue.key;
const projectKeyOf = (req) => req.context.extension.project.key;

resolver.define('getIssueReport', async (req) => issueReport(issueKeyOf(req)));

resolver.define('saveClassification', async (req) => {
  const { level, asil } = req.payload;
  await setClassification(issueKeyOf(req), level, asil);
  return issueReport(issueKeyOf(req));
});

resolver.define('acknowledgeLink', async (req) => {
  const issueKey = issueKeyOf(req);
  const { parentKey } = req.payload;
  const basics = await getIssueBasics(issueKey);
  await acknowledge(basics.projectKey, parentKey, issueKey, req.context.accountId);
  return issueReport(issueKey);
});

resolver.define('getProjectReport', async (req) => projectReport(projectKeyOf(req)));

resolver.define('loadDemoData', async (req) => {
  const projectKey = projectKeyOf(req);
  const created = await seedDemo(projectKey, DEMO_SPEC);
  // The JQL index on the new properties can lag a few seconds, so the page re-runs the report itself.
  return { created: Object.keys(created).length };
});

export const handler = resolver.getDefinitions();
