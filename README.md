# Trace Guard for Jira

Safety requirement traceability checks for automotive teams that keep their safety case in Jira.

Trace Guard follows the trace chain **safety goal, functional safety requirement, technical safety requirement, design element, verification test** and reports, with deterministic rules:

| Rule | Severity | What it catches |
|---|---|---|
| Missing downstream trace | high | A requirement with nothing traced below it. A technical safety requirement needs a design element (directly) and a verification test (directly or below its design element) |
| Not traced upstream | high (medium for tests) | Anything except a safety goal with no parent |
| Trace skips a level | medium | For example a safety goal linked straight to a technical safety requirement. Tests may trace to any requirement or design element |
| ASIL not set / not readable | high | Safety goals and requirements without a usable ASIL |
| Safety goal rated QM | medium | A safety goal whose ASIL is QM |
| ASIL lower than parent | high | A requirement rated below the highest ASIL of its parents, with no decomposition recorded |
| Decomposition source mismatch | high | A decomposed requirement whose bracket is not the original ASIL above it, or whose rating exceeds the rating it splits |
| Invalid decomposition pair | high | The two decomposed children of a parent are not a valid pair for the parent's ASIL (for example `B(D) + A(D)` under D) |
| Suspect link | high | The parent's summary, description or ASIL changed after the baseline of the link |
| Test not completed | low | A verification test whose Jira status is not in the Done category |
| Test closed without passing | high | A test closed with a resolution such as Won't Do, Duplicate or Failed |

Decomposition can be repeated: `D` to `B(D) + B(D)`, then a `B(D)` requirement may be refined by children that keep `B(D)` or split again into `A(D) + A(D)`. The bracket always keeps the original ASIL.

**Scope.** Trace Guard checks trace links, ASIL inheritance and the notation and pairing of decompositions. It does not judge whether decomposed elements are independent (dependent failure analysis), and it is not a certification tool.

The checks are plain JavaScript rules (`src/engine/trace.js`) with unit tests (`npm test`). The Rovo agent only explains what the rules found; it never decides whether a trace is valid.

## Where it shows up

- **Issue panel "Trace Guard"**: classify an issue (level, ASIL and, for a decomposed requirement, the original ASIL), see its upstream and downstream chain with how each upstream link was last baselined, its findings, and which items a change would affect. Suspect links have an "I reviewed this against ..." button for users who can edit the issue.
- **Project page "Trace Guard"** (a project tab, under More if hidden): per safety goal a *traced* bar (requirements with no high finding) and a *verified* bar (tests completed), and every finding in the project, filterable by severity. An empty project offers **Add demo safety case**.
- **Rovo agent "Trace Guard"** with two read-only actions: *Check project trace* and *Change impact*.

## How data is stored

- Level and ASIL: issue property `traceguard`, indexed for JQL, for example `issue.property[traceguard].level = "tsr"`. No custom field or screen setup is needed.
- Links: Jira issue links of any type except blocks, duplicates, clones and splits. The higher level is treated as upstream. Links between two items of the same level are ignored, and links to issues in other projects are not followed.
- Review baselines for suspect links: Forge storage, one record per project. The first time Trace Guard sees a link it stores a baseline marked as "first seen". A human review stores the reviewer's Atlassian account ID and the time.
- All Jira calls run as the current user, so Jira permissions apply as usual. No data leaves Atlassian. The Rovo actions never write anything.
- Up to 1000 classified items per project are checked; beyond that the app shows a warning.

## Trying it (for judges)

1. Install the app with the installation link from the submission.
2. Create an empty Jira software project (tested with the Kanban template), or open an existing empty one.
3. In the project, open the **Trace Guard** tab (under More if hidden) and click **Add demo safety case**. It creates 25 fictional issues (a power seat, its backrest lock and a brake light) and 21 links, then waits until Jira has indexed them.
4. Expected result: 3 high, 1 medium and 1 low finding, including an invalid decomposition `B(D) + A(D)` and a requirement whose ASIL (A) is lower than its parent (C). The backrest goal shows 0 of 3 requirements traced; the brake light goal shows 0 of 1 tests verified.
5. Open the issue with the lower ASIL (the finding links to it) and add the **Trace Guard** panel from the issue's apps menu.
6. To see a suspect link: edit the description of that issue's parent requirement, reload the child issue, then click **I reviewed this against ...**. The Review column shows the date.
7. Rovo (on a site with Rovo): open Rovo chat, choose the **Trace Guard** agent, and ask "What are the open trace gaps in project <KEY>?" or "What is affected if I change <KEY>-2?".

The demo data is invented. It does not come from any real vehicle, supplier or company.

## Development

```
npm install
npm test                  # rule engine unit tests
node test/demo-sim.mjs    # what the demo button should show, without Jira
forge deploy
forge install --site <your-site>.atlassian.net --product jira
```

License: MIT.
