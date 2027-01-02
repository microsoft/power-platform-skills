'use strict';
// The business rules the last build of an app left out because the environment cannot host business rules. Only a create tells: most environments do not offer
// the member rules are written through, and one that offers it can still answer that it is switched off (engine/build/writer/business-rules.js). Verify reads
// only, so it cannot ask; it lists a rule that is missing as "not available here" when this record names it, and counts it as missing otherwise.
//
// One small file per environment, solution and app: `<workspace>/unavailable-business-rules/<sha256>.json`,
//   { "version": 1, "environment": "<fingerprint>", "rules": ["[\"contoso_order\",\"Lock closed orders\"]"] }
// It holds what the last run of the business-rules phase found: the phase empties it before its first rule and adds each rule it leaves out, so a rule that a
// build makes, or that fails in another way, is not in it. A record that is missing, does not read back whole or is another environment's or app's names nothing.
// Where it cannot be emptied (the file is locked or write-protected), it is out of date from then on, and two things keep anybody from relying on it: a mark
// `<sha256>.json.void` beside it, where one can be written, makes it name nothing; and the build creates no rule that it names (keepLeftOut `holds`), since
// a create that ends in doubt would be taken for a rule that was left out. The mark is a text of its own each time. It is removed once the record could be
// emptied; where it cannot be, the record is written with that text (`outlives`), and a mark never counts against a record that outlives it.
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { ruleIdentity } = require('../contract/rule-settlement.js');
const { refusal } = require('../support/refusal.js');

const DIRECTORY = 'unavailable-business-rules';

function openUnavailableRules(ports, { workspaceDir, environment, solution, app }) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  const place = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    const dir = root && workspaceRoot(files.join(root, DIRECTORY), create);
    if (!dir) return null;
    const fingerprint = environmentFingerprint(environment);
    const name = sha256Of(ports)(JSON.stringify([fingerprint, String(solution).toLowerCase(), String(app).toLowerCase()]));
    return { file: files.join(dir, `${name}.json`), fingerprint };
  };
  const voidOf = (at) => `${at.file}.void`;
  // The mark beside the record at `at`; null when there is none. One that cannot be read throws, and then counts.
  const markOf = (at) => (isThere(voidOf(at)) ? files.readText(voidOf(at)) : null);
  const write = (at, rules) => {
    const mark = markOf(at);
    files.writeAtomic(at.file, `${JSON.stringify({ version: 1, environment: at.fingerprint, rules, ...(mark === null ? {} : { outlives: mark }) })}\n`);
  };
  // The record at `at`; null when there is none.
  const recordAt = (at) => {
    let stat;
    try { stat = files.lstat(at.file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('not a plain file');
    const record = JSON.parse(files.readText(at.file));
    const whole = record && record.version === 1 && record.environment === at.fingerprint && Array.isArray(record.rules) && record.rules.every((rule) => typeof rule === 'string');
    if (!whole) throw new Error('not a whole record');
    return record;
  };
  const isThere = (file) => { try { return Boolean(files.lstat(file)); } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
  return {
    /**
     * Empties the record, if there is one. `emptied` false when it could not be: what it says is then out of date, and is marked so where that can be written.
     * `mark`: the file of an earlier such mark that could not be removed.
     */
    clear() {
      let at = null;
      try {
        at = place(false);
        if (at !== null && isThere(at.file)) write(at, []);
      } catch {
        try { if (at) files.writeAtomic(voidOf(at), ports.entropy.uuid()); } catch { /* as said: the build then creates no rule it names */ }
        return { emptied: false };
      }
      try { if (at !== null && isThere(voidOf(at))) files.unlink(voidOf(at)); } catch { return { emptied: true, mark: voidOf(at) }; }
      return { emptied: true };
    },
    /** Names the rules this run left out so far. A record that cannot be kept is not kept: verify then counts them as missing. */
    keep(rules) {
      try { write(place(true), [...new Set(rules)]); } catch { /* as said */ }
    },
    /** The rules the record names, or []. */
    read() {
      try {
        const at = place(false);
        const record = at && recordAt(at);
        const mark = record ? markOf(at) : null;
        return record && (mark === null || record.outlives === mark) ? record.rules : [];
      } catch { return []; }
    },
    /** What is in a record that could not be emptied: { file, mark, names(rule) }, every rule where it cannot be read now; null where there is none. */
    standing() {
      let at = null;
      try { at = place(false); if (!at || !isThere(at.file)) return null; } catch { return null; }
      let [text, mark] = [null, null];
      try { if (isThere(voidOf(at))) mark = voidOf(at); } catch { /* none to name */ }
      try { text = files.readText(at.file); } catch { return { file: at.file, mark, names: () => true }; }
      let rules = [];
      try { rules = JSON.parse(text) && recordAt(at).rules; } catch { /* it names nothing, now and later */ }
      return { file: at.file, mark, names: (rule) => rules.includes(ruleIdentity(rule)) };
    },
  };
}

/**
 * The business-rules phase's way to leave a rule out: named in the run's `skipped` and, where the host keeps records (the writer's unavailableRules port), in the
 * workspace's record, which is emptied here, before the first rule - also for a spec that has no rule any more.
 * @returns {((rule: object) => void) & { holds(rule: object, run: object, inStep?: boolean): string }} `holds`: why an absent rule must not be created in this run, which
 *   then ends incomplete and says so, or ''. It says the line of the skipped rule too, unless the rule's own step does (`inStep`)
 */
function keepLeftOut(ports, { spec, opts, sol, skipped }) {
  const record = opts.env && ports.unavailableRules // a caller that names no environment has none to record it for
    ? ports.unavailableRules.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, solution: sol.uniqueName, app: appUniqueName(spec) }) : null;
  const { emptied, mark } = record ? record.clear() : { emptied: true };
  const standing = emptied ? null : record.standing();
  if (!emptied && typeof opts.warn === 'function') {
    opts.warn(`could not empty this workspace's record of business rules that are not available in this environment, so a later verify may list a missing rule there by mistake. Delete the folder ${DIRECTORY} in the workspace.`);
  }
  if (mark && typeof opts.warn === 'function') {
    opts.warn(`could not remove ${mark}. It marks an earlier record of business rules that are not available in this environment as out of date, and that record is over; the one of this run counts. Delete that file, or make it writable.`);
  }
  const left = [];
  const leaveOut = (rule) => {
    skipped.push(`${String(rule.entity).toLowerCase()}|${rule.name}`);
    left.push(ruleIdentity(rule));
    if (record) record.keep(left);
  };
  leaveOut.holds = (rule, { runner, markIncomplete }, inStep = false) => {
    if (!standing || !standing.names(rule)) return '';
    const label = `business rule "${rule.name}" on ${rule.entity}`;
    const why = 'not created: the record of an earlier build that left it out could not be emptied';
    if (!inStep) runner.skip('business-rules', `${label} (${why})`);
    const { code, message } = refusal(`${label}: it was not created, and nothing was sent for it. An earlier build found that this environment cannot host it, and the record of that could not be emptied: should the create end in doubt now, a later verify would take the rule for one that was left out. Delete the file ${standing.file}${standing.mark ? ` and its mark ${standing.mark}` : ''}, or make ${standing.mark ? 'them' : 'it'} writable, then run the same command again`, { code: 'rule-record-not-writable' });
    markIncomplete({ phase: 'business-rules', code, message });
    return why;
  };
  return leaveOut;
}

module.exports = { DIRECTORY, openUnavailableRules, keepLeftOut };
