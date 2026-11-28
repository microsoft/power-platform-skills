'use strict';

// THE CERTIFICATION READ'S MEMBERSHIP (helpers/route-parity.js certificationOrder): the one scenario whose engine run reads
// the new app's id in the root's end, before the private build directory goes and before the journal closes, where today's route
// reads it after the close and the snapshot lock cycle. Frozen from an engine-route run: the steps that move (the bodyless
// certification GET, its offer, send, answer and settle, then the private release) and the steps each crosses (the identity
// block crosses the terminal close and the lock cycle; the release crosses those and the baseline's CAS write and its line),
// 50 crossed pairs in all. Only in this scenario is the permutation compared away, and only with exactly these steps; the
// pairs are not counted under the clean-end rule (fixtures/route-parity/end-release.js), which does not name this scenario.
module.exports = Object.freeze({
  'changed-only-cold': Object.freeze({
    moved: Object.freeze([
      'offer get https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20\'contoso_oraclebuild\'&$top=1',
      'send GET https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20%27contoso_oraclebuild%27&$top=1',
      'answer GET https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20%27contoso_oraclebuild%27&$top=1',
      'settle get https://contoso.crm.dynamics.com/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20\'contoso_oraclebuild\'&$top=1',
      'rmSync <private-temp>/model-app-<pid>-<tempdir-1>',
    ]),
    crossedByIdentity: Object.freeze([
      'appendFileSync <run>/app/.maker-workspace/build-log.jsonl',
      'openSync <run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#27>.tmp',
      'writeFileSync <run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#27>.tmp',
      'closeSync <run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#27>.tmp',
      'renameSync <run>/app/.maker-workspace/build-status.json',
      'mkdirSync <run>/app/.maker-workspace',
      'writeFileSync <run>/app/.maker-workspace/apply-snapshot.lock',
      'rmSync <run>/app/.maker-workspace/apply-snapshot.lock',
    ]),
    crossedByRelease: Object.freeze([
      'appendFileSync <run>/app/.maker-workspace/build-log.jsonl',
      'openSync <run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#27>.tmp',
      'writeFileSync <run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#27>.tmp',
      'closeSync <run>/app/.maker-workspace/.build-status.json.<pid>.<nonce:status#27>.tmp',
      'renameSync <run>/app/.maker-workspace/build-status.json',
      'mkdirSync <run>/app/.maker-workspace',
      'writeFileSync <run>/app/.maker-workspace/apply-snapshot.lock',
      'rmSync <run>/app/.maker-workspace/apply-snapshot.lock',
      'mkdirSync <run>/app/.maker-workspace',
      'writeFileSync <run>/app/.maker-workspace/apply-snapshot.lock',
      'mkdirSync <run>/app/.maker-workspace',
      'openSync <run>/app/.maker-workspace/apply-snapshot.json.<pid>.1735689600000.<nonce:atomic>.tmp',
      'writeFileSync <run>/app/.maker-workspace/apply-snapshot.json.<pid>.1735689600000.<nonce:atomic>.tmp',
      'fsyncSync <run>/app/.maker-workspace/apply-snapshot.json.<pid>.1735689600000.<nonce:atomic>.tmp',
      'closeSync <run>/app/.maker-workspace/apply-snapshot.json.<pid>.1735689600000.<nonce:atomic>.tmp',
      'renameSync <run>/app/.maker-workspace/apply-snapshot.json',
      'rmSync <run>/app/.maker-workspace/apply-snapshot.lock',
      'stderr ✓ changed-only: baseline snapshot ELIGIBLE',
    ]),
    pairs: 50,
  }),
});
