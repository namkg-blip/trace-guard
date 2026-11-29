# Trace Guard for Jira

Safety requirement traceability checks for automotive teams that keep their safety case in Jira.

Trace Guard follows the trace chain **safety goal, functional safety requirement, technical safety requirement, design element, verification test** and reports, with deterministic rules:

| Rule | Severity | What it catches |
|---|---|---|
| Missing downstream trace | high | A safety goal with no functional safety requirement, a functional safety requirement with no technical safety requirement, or a technical safety requirement without a design element (directly) and a verification test (directly or below its design element) |
| Not traced upstream | high (medium for tests) | Anything except a safety goal with no parent in the project |
| Traced only outside this project | medium | An item whose only links go to another project; Trace Guard does not follow them |
| Trace skips a level | medium | For example a safety goal linked straight to a technical safety requirement. Tests may trace to any requirement or design element |
| ASIL not set / not readable | high | Safety goals and requirements without a usable ASIL; a safety goal written with a decomposition bracket |
| Safety goal rated QM | medium | A safety goal whose ASIL is QM |
| ASIL lower than parent | high | A requirement rated below the highest ASIL of its parents, with no decomposition recorded |
| Decomposition source mismatch | high | A decomposed requirement whose bracket is not the original ASIL above it, or whose rating exceeds the rating it splits |
| Invalid decomposition pair | high | The decomposed children of a parent are not exactly two, or not a valid pair for the parent's ASIL (for example `B(D) + A(D)` under D) |
| Decomposition notation dropped | medium | A child of a decomposed parent written `B` instead of `B(D)`, so the decomposition is no longer visible |
| Decomposed parts share an element | medium | The two parts of a valid decomposition trace to the same element below; check it in your dependent failure analysis |
| Suspect link | high | The parent's summary, description or ASIL changed after the baseline of the link, including edits made before Trace Guard first saw the link |
| Test not completed | low | A verification test with no recorded result whose Jira status is not in the Done category |
| Test not passed | high | A test with a recorded result of failed, or closed with a resolution such as Won't Do, Duplicate or Failed |

Decomposition can be repeated: `D` to `B(D) + B(D)`, then a `B(D)` requirement may be refined by children that keep `B(D)` or split again into `A(D) + A(D)` or `B(D) + QM(D)`. The bracket always keeps the original ASIL. Trace Guard checks one decomposition per parent.

**Scope.** Trace Guard checks trace links, ASIL inheritance and the notation and pairing of decompositions. It does not judge whether decomposed elements are independent (dependent failure analysis), it treats a test result as recorded in Jira (or the Jira status when no result is recorded), and it is not a certification tool.

The checks are plain JavaScript rules (`src/engine/trace.js`) with unit tests (`npm test`). The Rovo agent only explains what the rules found; it never decides whether a trace is valid and does not re-rank findings.

## Where it shows up

- **Issue panel "Trace Guard"** (add it from the issue's apps menu): classify an issue (level, ASIL, for a decomposed requirement the original ASIL, and for a test its result), see its upstream and downstream chain with who reviewed each upstream link and when, its findings, which items a change would affect, and its classification history. Users who can edit the issue can change the classification, remove it from the trace, and record a review of a suspect link.
- **Project page "Trace Guard"** (a project tab, under More if hidden): per safety goal a *traced* bar (requirements with no high finding) and a *verified* bar (technical safety requirements with a passed test, or a completed one where no result is recorded), every finding numbered in the order to fix it, how many links a person has reviewed, and the trace link type setting. An empty project offers **Add demo safety case**.
- **Rovo agent "Trace Guard"** with two read-only actions: *Check project trace* and *Change impact*.

## How data is stored

- Level, ASIL and test result: issue property `traceguard`, indexed for JQL, for example `issue.property[traceguard].level = "tsr"`. No custom field or screen setup is needed.
- Links: by default Jira issue links of every type except blocks, duplicates, clones and splits count as trace links (on a Jira Service Management site that includes types such as Problem/Incident). Project and Jira administrators can choose the trace link types on the project page. The higher level is treated as upstream. Links between two items of the same level are ignored, and links to issues in other projects are not followed.
- Forge storage, one key per record so concurrent users never overwrite each other:
  - one review baseline per trace link: the parent's text hash and the time, marked "first seen" when recorded automatically, or with the reviewer's Atlassian account ID when a person reviewed it;
  - the classification history of each issue: who, when, before and after;
  - project settings and a demo data marker.
- An issue-updated trigger records a parent edit that happened before Trace Guard first saw the link.
- UI and Rovo calls to Jira run as the current user, so Jira permissions apply as usual; the trigger has no user and reads issue properties and links as the app. No data leaves Atlassian. The Rovo actions never write anything.
- Up to 1000 classified items per project are checked; beyond that the app shows a warning.

## Trying it (for judges)

1. Install the app with the installation link from the submission.
2. Create an empty Jira software project (tested with the Kanban template), or open an existing empty one.
3. In the project, open the **Trace Guard** tab (under More if hidden) and click **Add demo safety case**. It creates 25 fictional issues (a power seat, its backrest lock and a brake light) and 21 links, then waits until Jira has indexed them.
4. Expected result: 3 high, 1 medium and 1 low finding. Number 1 is the invalid decomposition `B(D) + A(D)` under the ASIL D goal; numbers 2 and 3 are a requirement with no test whose ASIL (A) is lower than its parent (C). The power seat goal shows 2 of 3 technical safety requirements verified, the backrest goal 0 of 3 requirements traced, the brake light goal 0 of 1 verified.
5. Open the issue with the lower ASIL (the finding links to it) and add the **Trace Guard** panel from the issue's apps menu. Click **Edit classification**, set ASIL C and save: the ASIL finding disappears and the classification history shows the change.
6. To see a suspect link: edit the description of a requirement that has items below it, reload a child issue, then click **I reviewed this against ...**. The Review column shows who and when.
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
