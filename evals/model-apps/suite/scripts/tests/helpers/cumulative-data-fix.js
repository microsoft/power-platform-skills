'use strict';

const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const differential = require('./cli-differential.js');
const engine = require('../fixtures/cli-baselines/engine.json');
const fixture = require('../fixtures/cumulative-data-fix.json');

const apply = 'data-fix-apply';
const ticking = 'data-fix-apply-ticking';
const legacy = 'data-fix-resume-legacy';
const superseded = ['CLI-333', 'CLI-71'];
const scenarioIds = differential.SCENARIOS.map(({ id }) => id);
const scenarios = new Set(scenarioIds);
const equal = (a, b) => differential.canonical(a) === differential.canonical(b);
const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const have = (condition, message) => {
  if (!condition) throw new Error(message);
};

function validateEffectiveList(list) {
  const problems = differential.validateApproved(list);
  have(problems.length === 0, problems.join('\n'));
  // Unlike an ad hoc approved list, this list must cover every entry with a pin.
  const pins = differential.validatePins(list, list.pins);
  have(pins.length === 0, pins.join('\n'));
}

function validateScope(base, head, headCommit) {
  have(base?.commit === engine.commit, 'base recording is not from the engine baseline');
  have(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(headCommit) && head?.commit === headCommit && headCommit !== engine.commit,
    'candidate recording does not name the requested candidate commit');
  have(base.platform === 'win32' && head.platform === 'win32', 'the recordings must both be from Windows');
  for (const [side, recording] of [['base', base], ['candidate', head]]) {
    const ids = Object.keys(recording.scenarios ?? {});
    have(ids.length === scenarios.size && ids.every((id) => scenarios.has(id)), `${side} recording does not cover the full scenario set`);
    const skipped = ids.filter((id) => recording.scenarios[id]?.absent || recording.scenarios[id]?.timedOut);
    have(skipped.length === 0, `${side} recording did not finish these scenarios: ${skipped.join(', ')}`);
  }
  const { refused } = differential.compareRenumbered(base, head);
  const problems = [...differential.problemsOf(base), ...differential.problemsOf(head), ...refused.map(({ scenario, reason }) => `${scenario}: ${reason}`)];
  have(problems.length === 0, problems.join('\n'));
}

function validateAdditions(added, delta, defaultIds) {
  have(isMap(added) && equal(Object.keys(added).sort(), ['baseCommit', 'entries', 'pins', 'platform', 'supersedes']),
    'invalid Windows data-fix fixture fields');
  have(added.baseCommit === engine.commit && added.platform === 'win32', 'the data-fix fixture is for the Windows engine baseline');
  validateEffectiveList(added);
  have(isMap(added.supersedes) && equal(Object.keys(added.supersedes).sort(), superseded), 'unexpected superseded IDs');
  const originals = delta.filter(({ id }) => superseded.includes(id));
  const originalPins = differential.validatePins({ entries: originals }, added.supersedes);
  have(originalPins.length === 0, originalPins.join('\n'));

  const [folder, ...effects] = added.entries;
  have(added.entries.length === 47 && added.entries.every(({ id }, index) => id === `CLI-${8001 + index}`), 'unexpected Windows data-fix IDs');
  have(added.entries.every(({ id }) => !defaultIds.has(id)), 'a Windows data-fix ID collides with a default approval');
  have(equal(folder.match.scenarios, [apply, ticking]) && folder.count === 5 && originals.every((old) =>
    equal({ ...folder.match, scenarios: old.match.scenarios }, old.match) && folder.before === old.before && folder.after === old.after),
  'the five folder reads must replace the same subject in both apply scenarios');

  const keys = new Set();
  for (const entry of effects) {
    const { match: { scenarios: ids, platform, subject, part, change, subjectPattern }, before, after } = entry;
    have(ids.length === 1 && [ticking, legacy].includes(ids[0]) && platform === 'win32' && subjectPattern === undefined &&
      typeof subject === 'string' && ['spawns', 'fileOps'].includes(part) &&
      ((change === 'added' && before === null && after === subject) || (change === 'removed' && before === subject && after === null)),
    `${entry.id}: not a literal Windows data-fix operation`);
    const key = differential.canonical(entry.match);
    have(!keys.has(key), `${entry.id}: duplicate operation selector`);
    keys.add(key);
  }
}

/** Build the explicit Windows engine-baseline list without editing either commit's approvals. */
function buildEffectiveList(base, head, { headCommit, baseList, headList, added = fixture }) {
  validateScope(base, head, headCommit);
  validateEffectiveList(baseList);
  validateEffectiveList(headList);
  const { entries: delta, problems } = differential.entriesBetween(baseList, headList);
  have(problems.length === 0, problems.join('\n'));
  validateAdditions(added, delta, new Set(headList.entries.map(({ id }) => id)));
  const keep = delta.filter(({ id }) => !superseded.includes(id));
  const entries = [...keep, ...added.entries];
  const pins = Object.fromEntries([...keep.map(({ id }) => [id, headList.pins[id]]), ...Object.entries(added.pins)]);
  const effective = { entries, pins };
  validateEffectiveList(effective);
  return effective;
}

function checkResidual(before, after) {
  // Use only the original unexplained POST rows as the reference; inspect the entire new residual, not a filtered verdict.
  const post = before.unexplained.filter(({ scenario }) => scenario === 'raw-post-500');
  have(post.length === 8 && isDeepStrictEqual(after.unexplained, post), 'the remaining differences are not the original eight POST rows');
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    have(args.length === 4, 'usage: cumulative-data-fix.js <base.json> <candidate.json> <candidate-commit> <effective.json>');
    const [baseFile, headFile, ref, out] = args;
    const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
    const headCommit = differential.resolveCommit(ref);
    const effective = buildEffectiveList(read(baseFile), read(headFile), {
      headCommit,
      baseList: differential.approvedAt(differential.resolveCommit(engine.commit)),
      headList: differential.approvedAt(headCommit),
    });
    fs.writeFileSync(out, `${JSON.stringify(effective, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}

module.exports = { buildEffectiveList, validateEffectiveList, checkResidual };
