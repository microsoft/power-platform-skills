'use strict';
// The business rules the last build of an app left out because the environment cannot host business rules. Only a create tells: most environments do not offer
// the member rules are written through, and one that offers it can still answer that it is switched off (engine/build/writer/business-rules.js). Verify reads
// only, so it cannot ask; it lists a rule that is missing as "not available here" when this record names it, and counts it as missing otherwise.
//
// One small file per environment, solution and app: `<workspace>/unavailable-business-rules/<sha256>.json`,
//   { "version": 1, "environment": "<fingerprint>", "rules": ["[\"contoso_order\",\"Lock closed orders\"]"] }
// It holds what the last run of the business-rules phase found: the phase empties it before its first rule and adds each rule it leaves out, so a rule that a
// build makes, or that fails in another way, is not in it. A record that is missing, does not read back whole or is another environment's or app's names nothing.
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { lc, isDeclaredRule, ruleKey } = require('../contract/rule-settlement.js');

const DIRECTORY = 'unavailable-business-rules';

/**
 * A rule as the build's record of rules it left out names it, one text: its table and name, and for a declared rule its
 * managed key too, since another key - or none - is another rule that may share both.
 *   ["contoso_order","Lock closed orders"]   ["contoso_order","Lock closed orders","lock-closed"]
 */
function ruleIdentity(rule) {
  return JSON.stringify([lc(rule.entity), String(rule.name || ''), ...(isDeclaredRule(rule) ? [ruleKey(rule)] : [])]);
}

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
  const write = (at, rules) => files.writeAtomic(at.file, `${JSON.stringify({ version: 1, environment: at.fingerprint, rules })}\n`);
  // The rules of the record at `at`; null when there is none.
  const rulesAt = (at) => {
    let stat;
    try { stat = files.lstat(at.file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('not a plain file');
    const record = JSON.parse(files.readText(at.file));
    const whole = record && record.version === 1 && record.environment === at.fingerprint && Array.isArray(record.rules) && record.rules.every((rule) => typeof rule === 'string');
    if (!whole) throw new Error('not a whole record');
    return record.rules;
  };
  return {
    /** Empties the record, if there is one. False when it could not be: what it says may then be out of date. */
    clear() {
      try {
        const at = place(false);
        let there = false;
        try { there = at !== null && Boolean(files.lstat(at.file)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (there) write(at, []);
        return true;
      } catch { return false; }
    },
    /** Names the rules this run left out so far. A record that cannot be kept is not kept: verify then counts them as missing. */
    keep(rules) {
      try { write(place(true), [...new Set(rules)]); } catch { /* as said */ }
    },
    /** The rules the record names, or []. */
    read() {
      try { const at = place(false); return (at && rulesAt(at)) || []; } catch { return []; }
    },
  };
}

/**
 * The business-rules phase's way to leave a rule out: named in the run's `skipped` and, where the host keeps records (the writer's unavailableRules port), in the
 * workspace's record, which is emptied here, before the first rule - also for a spec that has no rule any more.
 * @returns {(rule: object) => void}
 */
function keepLeftOut(ports, { spec, opts, sol, skipped }) {
  const record = opts.env && ports.unavailableRules // a caller that names no environment has none to record it for
    ? ports.unavailableRules.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, solution: sol.uniqueName, app: appUniqueName(spec) }) : null;
  if (record && !record.clear() && typeof opts.warn === 'function') {
    opts.warn(`could not empty this workspace's record of business rules that are not available in this environment, so a later verify may list a missing rule there by mistake. Delete the folder ${DIRECTORY} in the workspace.`);
  }
  const left = [];
  return (rule) => {
    skipped.push(`${String(rule.entity).toLowerCase()}|${rule.name}`);
    left.push(ruleIdentity(rule));
    if (record) record.keep(left);
  };
}

module.exports = { DIRECTORY, ruleIdentity, openUnavailableRules, keepLeftOut };
