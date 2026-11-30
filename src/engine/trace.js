/**
 * Trace Guard rule engine.
 *
 * Pure functions only: no Forge or Jira calls in this file, so the same rules run
 * in the issue panel, the project page, the Rovo actions and the unit tests.
 *
 * Input model (built by the data layer from Jira issues and links):
 *   nodes: [{ key, summary, level, asil: { rating, decomposedFrom }, statusCategory, versionHash }]
 *     level        one of LEVELS below
 *     asil.rating  'QM' | 'A' | 'B' | 'C' | 'D' | null (not set)
 *     asil.decomposedFrom  null, or the rating this requirement was decomposed from,
 *                  written in the usual public notation, e.g. "B(D)" = rating B, from D
 *     statusCategory  'new' | 'indeterminate' | 'done' (Jira status category)
 *     versionHash  hash of the safety-relevant content (summary, description, ASIL)
 *   links: [{ from, to }]   from = upstream (parent) key, to = downstream (child) key
 *   acks:  { "<from>-><to>": versionHashOfParentWhenReviewed }
 *
 * Output: findings [{ rule, severity, key, related, message }]
 * Every finding is produced by a deterministic rule. Nothing here guesses.
 */

export const LEVELS = ['safety-goal', 'fsr', 'tsr', 'design', 'test'];

export const LEVEL_LABELS = {
  'safety-goal': 'Safety goal',
  fsr: 'Functional safety requirement',
  tsr: 'Technical safety requirement',
  design: 'Design element',
  test: 'Verification test',
};

// Which downstream levels each level must be traced to.
// A technical safety requirement needs both a design element and a test.
export const REQUIRED_DOWNSTREAM = {
  'safety-goal': [['fsr']],
  fsr: [['tsr']],
  tsr: [['design'], ['test']],
  design: [],
  test: [],
};

// Which upstream levels are allowed as a parent of each level.
export const ALLOWED_UPSTREAM = {
  'safety-goal': [],
  fsr: ['safety-goal'],
  tsr: ['fsr'],
  design: ['tsr'],
  test: ['tsr', 'design', 'fsr', 'safety-goal'],
};

const RANK = { QM: 0, A: 1, B: 2, C: 3, D: 4 };

// Jira resolutions that close a test without it passing (whole names, not substrings).
const NOT_PASSED = /^(won'?t do|won'?t fix|duplicate|cannot reproduce|incomplete|failed|fail|rejected|declined|abandoned|obsolete|not done)$/i;

// Valid decomposition pairs (public, commonly published scheme).
// Key: the rating being decomposed. Value: allowed unordered pairs of child ratings.
export const DECOMPOSITION_PAIRS = {
  D: [['C', 'A'], ['B', 'B'], ['D', 'QM']],
  C: [['B', 'A'], ['C', 'QM']],
  B: [['A', 'A'], ['B', 'QM']],
  A: [['A', 'QM']],
};

/** Parse "B(D)" -> { rating: 'B', decomposedFrom: 'D' }, "D" -> { rating: 'D', decomposedFrom: null }. */
export function parseAsil(text) {
  if (text === null || text === undefined) return { rating: null, decomposedFrom: null };
  const t = String(text).trim().toUpperCase().replace(/^ASIL\s*/, '');
  if (t === '') return { rating: null, decomposedFrom: null };
  const m = t.match(/^(QM|[ABCD])\s*(?:\(\s*([ABCD])\s*\))?$/);
  if (!m) return { rating: null, decomposedFrom: null, invalid: String(text) };
  return { rating: m[1], decomposedFrom: m[2] || null };
}

export function formatAsil(asil) {
  if (!asil || !asil.rating) return 'not set';
  return asil.decomposedFrom ? `${asil.rating}(${asil.decomposedFrom})` : asil.rating;
}

/** Build adjacency maps once so every rule is O(nodes + links). */
export function indexGraph(nodes, links) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const down = new Map(nodes.map((n) => [n.key, []]));
  const up = new Map(nodes.map((n) => [n.key, []]));
  for (const l of links) {
    if (!byKey.has(l.from) || !byKey.has(l.to)) continue; // link to an untracked issue
    down.get(l.from).push(l.to);
    up.get(l.to).push(l.from);
  }
  return { byKey, down, up };
}

/** The parent with the highest ASIL rating. Its rating is what the child inherits. */
function strongestParent(node, g) {
  let best = null;
  for (const pk of g.up.get(node.key)) {
    const p = g.byKey.get(pk);
    const r = p.asil && p.asil.rating;
    // Ties go to the parent with the higher original ASIL, then the lower key, so the result is stable.
    if (r && (best === null || RANK[r] > RANK[best.asil.rating]
      || (RANK[r] === RANK[best.asil.rating] && (RANK[originalAsil(p)] > RANK[originalAsil(best)]
        || (RANK[originalAsil(p)] === RANK[originalAsil(best)] && p.key.localeCompare(best.key, 'en', { numeric: true }) < 0))))) best = p;
  }
  return best;
}

/**
 * The original ASIL a decomposition must name in brackets.
 * Decomposition can be repeated (D -> B(D) -> A(D) + A(D)); the bracket keeps the original
 * rating, so below a parent that is itself decomposed it is the parent's bracket.
 */
function originalAsil(parent) {
  return parent.asil.decomposedFrom || parent.asil.rating;
}

/**
 * A child that repeats a decomposed parent's notation exactly (parent B(D), child B(D))
 * is refining that requirement, not starting a new decomposition.
 */
function inheritsDecomposed(child, parent) {
  return Boolean(parent.asil && parent.asil.decomposedFrom && child.asil
    && child.asil.decomposedFrom === parent.asil.decomposedFrom
    && child.asil.rating === parent.asil.rating);
}

/**
 * Verification tests that belong to a technical safety requirement: tests linked to it directly,
 * and tests below one of its design elements when no other TSR shares that design element.
 * A test reached only through a shared design element does not count, so one test cannot
 * silently verify two requirements.
 */
export function ownTests(tsrKey, g) {
  const out = [];
  for (const k of g.down.get(tsrKey)) {
    const c = g.byKey.get(k);
    if (c.level === 'test') out.push(c);
    if (c.level === 'design') {
      const tsrParents = g.up.get(k).filter((u) => g.byKey.get(u).level === 'tsr');
      if (tsrParents.length === 1) {
        for (const t of g.down.get(k)) if (g.byKey.get(t).level === 'test') out.push(g.byKey.get(t));
      }
    }
  }
  return [...new Map(out.map((t) => [t.key, t])).values()];
}

/** Tests below this TSR's design elements that other TSRs share (not counted as its own). */
function sharedDesignTests(tsrKey, g) {
  const out = [];
  for (const k of g.down.get(tsrKey)) {
    if (g.byKey.get(k).level !== 'design') continue;
    const tsrParents = g.up.get(k).filter((u) => g.byKey.get(u).level === 'tsr');
    if (tsrParents.length > 1) for (const t of g.down.get(k)) if (g.byKey.get(t).level === 'test') out.push(g.byKey.get(t));
  }
  return out;
}

/** Every node below a key, at any depth. */
export function descendants(key, g) {
  const out = [];
  const seen = new Set([key]);
  const stack = [...g.down.get(key)];
  while (stack.length) {
    const k = stack.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(g.byKey.get(k));
    stack.push(...g.down.get(k));
  }
  return out;
}

function pairMatches(pair, a, b) {
  return (pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a);
}

/** Group nodes into pairs that each cover a listed pair; null if impossible (small n, brute force). */
function pairUp(nodesToPair, pairs) {
  if (nodesToPair.length === 0) return [];
  const [first, ...rest] = nodesToPair;
  for (let i = 0; i < rest.length; i += 1) {
    if (pairs.some((p) => pairCovers(p, first.asil.rating, rest[i].asil.rating))) {
      const tail = pairUp(rest.filter((_, j) => j !== i), pairs);
      if (tail) return [[first, rest[i]], ...tail];
    }
  }
  return null;
}

/**
 * A decomposition is valid when it matches one of the listed pairs, or a scheme resulting in
 * higher ASILs (each part at least as high as its counterpart in a listed pair), as the public
 * standard text allows. Example under D: C(D) + B(D) covers the C + A pair.
 */
function pairCovers(pair, a, b) {
  const ge = (x, y) => RANK[x] >= RANK[y];
  return (ge(a, pair[0]) && ge(b, pair[1])) || (ge(a, pair[1]) && ge(b, pair[0]));
}

export function analyze({ nodes, links, acks = {} }) {
  const g = indexGraph(nodes, links);
  const findings = [];
  const add = (rule, severity, key, related, message) =>
    findings.push({ rule, severity, key, related, message });

  for (const n of nodes) {
    const downs = g.down.get(n.key).map((k) => g.byKey.get(k));
    const ups = g.up.get(n.key).map((k) => g.byKey.get(k));

    // R1 missing downstream trace. A design element must be a direct child;
    // a verification test may also sit further down (TSR -> design -> test).
    for (const group of REQUIRED_DOWNSTREAM[n.level] || []) {
      const pool = group.includes('test') ? ownTests(n.key, g) : downs;
      if (group.includes('test') && !pool.length && sharedDesignTests(n.key, g).length) {
        add('test-not-specific', 'medium', n.key, sharedDesignTests(n.key, g).map((t) => t.key),
          `Tests exist only below a design element shared with other technical safety requirements; link a test directly to ${n.key} so it is verified on its own.`);
        continue;
      }
      if (!pool.some((d) => group.includes(d.level))) {
        add('missing-downstream', 'high', n.key, [],
          `${LEVEL_LABELS[n.level]} has no linked ${group.map((x) => LEVEL_LABELS[x].toLowerCase()).join(' or ')}.`);
      }
    }

    // R2 orphan: everything except a safety goal needs a parent
    if (n.level !== 'safety-goal' && ups.length === 0) {
      if (n.externalLinks && n.externalLinks.length) {
        add('upstream-outside', 'medium', n.key, n.externalLinks,
          `${LEVEL_LABELS[n.level]} is linked only to items outside this project (${n.externalLinks.join(', ')}); Trace Guard does not follow those links, so check the trace there.`);
      } else {
        add('orphan', n.level === 'test' ? 'medium' : 'high', n.key, [],
          `${LEVEL_LABELS[n.level]} is not traced to any upstream item.`);
      }
    }

    // R3 wrong level: parent level not allowed (for example a goal linked straight to a test)
    for (const p of ups) {
      if (!ALLOWED_UPSTREAM[n.level].includes(p.level)) {
        add('level-skip', 'medium', n.key, [p.key],
          `Traced to ${LEVEL_LABELS[p.level].toLowerCase()} ${p.key}, which skips a level.`);
      }
    }

    // R4 ASIL not set / unreadable on safety requirements
    if (['safety-goal', 'fsr', 'tsr'].includes(n.level)) {
      if (n.asil && n.asil.invalid) {
        add('asil-invalid', 'high', n.key, [], `ASIL value "${n.asil.invalid}" is not readable.`);
      } else if (!n.asil || !n.asil.rating) {
        add('asil-missing', 'high', n.key, [], 'ASIL is not set.');
      } else if (n.level === 'safety-goal' && n.asil.decomposedFrom) {
        add('decomposition-source', 'high', n.key, [], `A safety goal is not decomposed; write its ASIL without a bracket (found ${formatAsil(n.asil)}).`);
      } else if (n.level === 'safety-goal' && n.asil.rating === 'QM') {
        add('goal-qm', 'medium', n.key, [], 'This safety goal is rated QM. Check the rating: a QM hazard does not usually need a safety goal.');
      }
    }

    // R5 ASIL inheritance and decomposition.
    // A child carries at least the highest parent ASIL, unless it records a decomposition.
    // A decomposed child names the original ASIL in brackets; repeated decomposition keeps it.
    if (['fsr', 'tsr'].includes(n.level) && n.asil && n.asil.rating) {
      const p = strongestParent(n, g);
      if (p) {
        const need = p.asil.rating;
        if (n.asil.decomposedFrom) {
          const expected = originalAsil(p);
          if (n.asil.decomposedFrom !== expected) {
            add('decomposition-source', 'high', n.key, [p.key],
              `Written as decomposed from ASIL ${n.asil.decomposedFrom}, but the original ASIL above it is ${expected} (parent ${p.key} is ${formatAsil(p.asil)}).`);
          } else if (RANK[n.asil.rating] > RANK[need]) {
            add('decomposition-source', 'high', n.key, [p.key],
              `ASIL ${formatAsil(n.asil)} is higher than its parent ${p.key} (${formatAsil(p.asil)}); a decomposed rating cannot exceed the rating it splits.`);
          }
        } else if (RANK[n.asil.rating] < RANK[need]) {
          add('asil-lower-than-parent', 'high', n.key, [p.key],
            `ASIL ${n.asil.rating} is lower than the inherited ASIL ${need}, and no decomposition is recorded.`);
        } else if (p.asil.decomposedFrom && n.asil.rating === need) {
          add('decomposition-notation-lost', 'medium', n.key, [p.key],
            `Parent ${p.key} is ${formatAsil(p.asil)}, but this requirement is written ${n.asil.rating} without the bracket. Keep ${formatAsil(p.asil)} so the decomposition (and its independence argument) stays visible.`);
        }
      }
    }

    // R6 suspect links: parent content changed since this child was last reviewed
    // A baseline is either recorded automatically the first time Trace Guard sees the link
    // ({ auto: true }) or by a person pressing "I reviewed this" ({ by, at }).
    for (const p of ups) {
      const ack = acks[`${p.key}->${n.key}`];
      const ackHash = ack && (typeof ack === 'string' ? ack : ack.h);
      if (ackHash && p.versionHash && ackHash !== p.versionHash) {
        const byPerson = ack && typeof ack === 'object' && !ack.auto;
        const beforeFirst = ackHash === 'changed-before-first-baseline';
        const reclassified = ackHash === 'classification-changed';
        add('suspect', 'high', n.key, [p.key], byPerson
          ? `${p.key} changed after this item was last reviewed against it.`
          : reclassified
            ? `The classification of ${p.key} or ${n.key} changed; review this link again.`
          : beforeFirst
            ? `${p.key} was edited after this link was made, and nobody has reviewed this item against it yet.`
            : `${p.key} changed after Trace Guard first recorded this link, and nobody has reviewed it since.`);
      }
    }

    // R7 test not yet passed (status category not done)
    // A recorded result (pass / fail) wins. Without one, the Jira status and resolution decide.
    if (n.level === 'test') {
      if (n.result === 'fail') {
        add('test-not-passed', 'high', n.key, [], 'Verification test result is recorded as failed.');
      } else if (n.result === 'pass') {
        if (n.statusCategory !== 'done') {
          add('test-open', 'low', n.key, [], 'A pass is recorded, but the test is still open in Jira; close it when the result is final.');
        }
      } else if (n.statusCategory !== 'done') {
        add('test-open', 'low', n.key, [], 'Verification test is not completed yet (no result recorded).');
      } else if (n.resolution && NOT_PASSED.test(n.resolution)) {
        add('test-not-passed', 'high', n.key, [], `Verification test was closed as "${n.resolution}", not as passed.`);
      }
    }
  }

  /** Two decomposed parts allocated to the same design element or requirement (tests may be shared). */
  function checkShared(parent, two, original) {
    const below = two.map((c) => new Set(descendants(c.key, g).filter((d) => d.level !== 'test').map((d) => d.key)));
    const shared = [...below[0]].filter((k) => below[1].has(k)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (shared.length) {
      add('decomposition-shared', 'high', parent.key, [...two.map((c) => c.key), ...shared],
        `${two.map((c) => formatAsil(c.asil)).join(' + ')} (${two.map((c) => c.key).join(', ')}): both parts are allocated to ${shared.join(', ')}. A decomposition needs the parts on sufficiently independent elements; give each part its own element or record the decomposition differently.`);
    }
  }

  // R9 link written against the direction the project declared for its link type
  for (const l of links) {
    if (l.reversed && g.byKey.has(l.from) && g.byKey.has(l.to)) {
      add('link-direction', 'medium', l.to, [l.from],
        `The "${l.linkType}" link between ${l.from} and ${l.to} points the other way from the direction set for this link type; ${l.from} is the higher level, so it should be the upstream end.`);
    }
  }

  // R8 decomposition must come in valid pairs under the same parent.
  // The pair is checked against the parent's own rating, so a B(D) parent may split into A(D) + A(D)
  // or B(D) + QM(D). A child that only repeats a decomposed parent's notation, with no other
  // decomposed sibling, is refinement of that requirement rather than a new split.
  for (const parent of nodes) {
    if (!parent.asil || !parent.asil.rating) continue;
    const decomposed = g.down
      .get(parent.key)
      .map((k) => g.byKey.get(k))
      // A child with several parents takes part only in the split its bracket refers to.
      .filter((c) => c.asil && c.asil.decomposedFrom && c.asil.decomposedFrom === originalAsil(parent));
    const newParts = decomposed.filter((c) => !inheritsDecomposed(c, parent));
    if (newParts.length === 0) continue; // only refinement below this parent
    // A child that repeats the parent's notation is part of the split only when it is needed to
    // complete a pair (B(D) -> B(D) + QM(D)); next to a full pair it is plain refinement.
    const refining = decomposed.filter((c) => inheritsDecomposed(c, parent));
    const split = (newParts.length % 2 === 1 ? [...newParts, ...refining.slice(0, 1)] : newParts)
      // Stable order for messages: higher rating first, then issue key.
      .sort((x, y) => RANK[y.asil.rating] - RANK[x.asil.rating] || x.key.localeCompare(y.key, 'en', { numeric: true }));
    const original = originalAsil(parent);
    const keys = split.map((c) => c.key);
    if (split.length !== 2) {
      // Several decompositions under one parent: accept when the parts can be grouped into valid pairs.
      const pairs4 = DECOMPOSITION_PAIRS[parent.asil.rating] || [];
      const grouping = split.length % 2 === 0 && split.length <= 8 ? pairUp(split, pairs4) : null;
      if (grouping) {
        for (const [x, y] of grouping) checkShared(parent, [x, y], original);
        continue;
      }
      add('decomposition-pair', 'high', parent.key, keys,
        `Decomposition of ASIL ${formatAsil(parent.asil)} needs its parts in valid pairs; found ${split.length} part${split.length === 1 ? '' : 's'} (${split.map((c) => `${c.key} ${formatAsil(c.asil)}`).join(', ')}) that cannot all be paired.`);
      continue;
    }
    const written = split.map((c) => formatAsil(c.asil)).join(' + ');
    const sameSource = split.every((c) => c.asil.decomposedFrom === original);
    const pairs = DECOMPOSITION_PAIRS[parent.asil.rating] || [];
    if (!sameSource) {
      add('decomposition-pair', 'high', parent.key, keys,
        `${written}: both parts of a decomposition must name the original ASIL ${original}.`);
    } else if (!pairs.some((p) => pairCovers(p, split[0].asil.rating, split[1].asil.rating))) {
      add('decomposition-pair', 'high', parent.key, keys,
        `${written} is not a valid decomposition of ASIL ${formatAsil(parent.asil)}.`);
    } else {
      checkShared(parent, split, original);
    }
  }

  return findings;
}

/**
 * Coverage per safety goal, two measures:
 *  - traced: requirements below the goal with no high finding. A decomposition error
 *    counts against the parent and both children.
 *  - verified: technical safety requirements below the goal whose own tests (linked directly,
 *    or below a design element no other TSR shares) all have a recorded pass, with no suspect
 *    link on the way. A requirement with no test at all counts as not verified.
 */
export function coverage({ nodes, links }, findings) {
  const g = indexGraph(nodes, links);
  const problemKeys = new Set();
  for (const f of findings) {
    if (f.severity !== 'high' || f.rule === 'test-not-passed') continue;
    problemKeys.add(f.key);
    if (['decomposition-pair', 'decomposition-shared'].includes(f.rule)) (f.related || []).forEach((k) => problemKeys.add(k));
  }
  // Verified means a recorded pass. A test that is done in Jira but has no result is "completed,
  // no result" and is counted separately, because a closed ticket is not evidence of a pass.
  const passed = (t) => t.result === 'pass';
  const failed = (t) => t.result === 'fail' || (!t.result && t.resolution && NOT_PASSED.test(t.resolution));
  // A test is stale when any link on its path from the TSR (TSR -> test, or TSR -> design -> test),
  // or the TSR's own link to its parent, is suspect: it was run against an older version.
  const suspectLinks = new Set(findings.filter((f) => f.rule === 'suspect').flatMap((f) => (f.related || []).map((p) => `${p}->${f.key}`)));
  const suspectKeys = new Set(findings.filter((f) => f.rule === 'suspect').map((f) => f.key));
  const isStale = (tsr, test) => {
    if (suspectLinks.has(`${tsr.key}->${test.key}`)) return true;
    return g.up.get(test.key).some((d) => g.byKey.get(d).level === 'design'
      && suspectLinks.has(`${tsr.key}->${d}`) && g.down.get(tsr.key).includes(d))
      || g.up.get(test.key).some((d) => g.byKey.get(d).level === 'design' && suspectLinks.has(`${d}->${test.key}`));
  };
  const completedNoResult = (t) => !t.result && t.statusCategory === 'done' && !(t.resolution && NOT_PASSED.test(t.resolution));
  return nodes
    .filter((n) => n.level === 'safety-goal')
    .map((goal) => {
      const below = descendants(goal.key, g);
      const reqs = below.filter((n) => ['fsr', 'tsr'].includes(n.level));
      const tsrs = below.filter((n) => n.level === 'tsr');
      const verified = tsrs.filter((t) => {
        const own = ownTests(t.key, g);
        // Every own test must have a recorded pass, none may be stale, and the TSR itself must be current.
        return own.length > 0 && own.every(passed) && !own.some((x) => isStale(t, x)) && !suspectKeys.has(t.key);
      });
      const needsReverification = tsrs.filter((t) => !verified.includes(t)
        && (ownTests(t.key, g).some((x) => passed(x) && isStale(t, x)) || (suspectKeys.has(t.key) && ownTests(t.key, g).some(passed))));
      return {
        key: goal.key,
        summary: goal.summary,
        asil: formatAsil(goal.asil),
        requirements: reqs.length,
        clean: reqs.filter((n) => !problemKeys.has(n.key)).length,
        goalClean: !problemKeys.has(goal.key),
        tsrs: tsrs.length,
        tsrsVerified: verified.length,
        tsrsVerifiedWithFindings: verified.filter((t) => problemKeys.has(t.key)).length,
        tsrsNeedReverification: needsReverification.length,
        tsrsCompletedNoResult: tsrs.filter((t) => !verified.includes(t) && ownTests(t.key, g).some(completedNoResult)).length,
      };
    });
}

/** Everything downstream of a key: used for "what is affected if I change this". */
export function impact({ nodes, links }, key) {
  const g = indexGraph(nodes, links);
  if (!g.byKey.has(key)) return [];
  const out = [];
  const seen = new Set([key]);
  let frontier = [key];
  let depth = 0;
  while (frontier.length) {
    depth += 1;
    const next = [];
    for (const k of frontier) {
      for (const d of g.down.get(k)) {
        if (seen.has(d)) continue;
        seen.add(d);
        const n = g.byKey.get(d);
        out.push({ key: d, level: n.level, summary: n.summary, depth });
        next.push(d);
      }
    }
    frontier = next;
  }
  return out;
}

/** Safety goals above a key (walking upstream). Used so answers never have to guess the goal. */
export function goalsOf({ nodes, links }, key) {
  const g = indexGraph(nodes, links);
  if (!g.byKey.has(key)) return [];
  const seen = new Set();
  const stack = [key];
  const goals = [];
  while (stack.length) {
    const k = stack.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    const n = g.byKey.get(k);
    if (n.level === 'safety-goal') goals.push(k);
    stack.push(...g.up.get(k));
  }
  return goals.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}
