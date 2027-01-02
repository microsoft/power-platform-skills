'use strict'; // @test area=teardown layer=entry kind=guard
// The teardown command line's argument errors, exactly: for no arguments, --help, an unknown or mistyped flag, a value-taking flag
// without its value, and a missing --env or spec, the process prints the same bytes on the same stream and exits 1, before it reads
// any file (the spec named here does not exist). The usage text is written out in full below, so a change of one character in it, a
// flag check dropped, or a check that moves after the spec is read fails here. Where two value-taking flags are both bare, the one
// reported is the first of the tool's own list (--env, --spec, --workspace), wherever each stands on the command line. Where both
// --spec and a positional spec are given, --spec is the one read: the last rows name specs that do not exist, so the file the error
// names shows which was read.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const ENTRY = path.resolve(PLUGIN_ROOT, 'scripts', 'teardown-model-app.js');
const USAGE =
  'Usage: node scripts/teardown-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--apply] [--allow-destructive] [--clear-workspace] [--workspace <dir>] [--delete-unproved <id>,<id> --approve <digest>]\n' +
  '  Note: --workspace names the build\'s workspace (default: .maker-workspace next to the spec). Teardown fences its --changed-only snapshot there before deleting anything, and --clear-workspace removes it after a clean run; the SDK itself uses a throwaway workspace.';
const ENV = 'https://contoso.crm.dynamics.com';
const flagError = (message) => `✗ ${message}\n${USAGE}\n`;
const usageOnly = `${USAGE}\n`;
// Node's own words for a spec file that is not there, with the run's folder written as <cwd>.
const notFound = (folder) => `ENOENT: no such file or directory, open '${path.join('<cwd>', folder, 'app-spec.json')}'\n`;

const CASES = [
  { name: 'no arguments', argv: [], stderr: usageOnly },
  { name: '--help (not a flag of this tool)', argv: ['--help'], stderr: flagError('unknown flag(s): --help') },
  { name: 'a mistyped safety flag', argv: ['--env', ENV, '--spec', '@missing/app-spec.json', '--apply', '--allow-destructiv'], stderr: flagError('unknown flag(s): --allow-destructiv (did you mean --allow-destructive?)') },
  { name: 'an unknown flag that swallows the next token', argv: ['--envv', ENV, '--workspace'], stderr: flagError('unknown flag(s): --envv (did you mean --env?)') },
  { name: '--env without a value', argv: ['--env', '--spec', '@missing/app-spec.json'], stderr: flagError('--env requires a value') },
  { name: '--env= empty', argv: ['--env=', '--spec', '@missing/app-spec.json'], stderr: flagError('--env requires a value') },
  { name: '--spec without a value', argv: ['--env', ENV, '--spec', '--apply'], stderr: flagError('--spec requires a value') },
  { name: '--workspace without a value', argv: ['--env', ENV, '--spec', '@missing/app-spec.json', '--workspace'], stderr: flagError('--workspace requires a value') },
  { name: '--workspace blank', argv: ['--env', ENV, '--spec', '@missing/app-spec.json', '--workspace', ' '], stderr: flagError('--workspace requires a value') },
  { name: 'no --env', argv: ['--spec', '@missing/app-spec.json', '--apply', '--allow-destructive'], stderr: usageOnly },
  { name: 'no spec', argv: ['--env', ENV, '--apply'], stderr: usageOnly },
  { name: 'a positional spec but no --env', argv: ['missing/app-spec.json'], stderr: usageOnly },
  { name: 'bare --env then bare --spec', argv: ['--env', '--spec'], stderr: flagError('--env requires a value') },
  { name: 'bare --spec then bare --env', argv: ['--spec', '--env'], stderr: flagError('--env requires a value') },
  { name: 'bare --workspace then bare --spec', argv: ['--workspace', '--spec', '--env', ENV], stderr: flagError('--spec requires a value') },
  { name: 'bare --spec, --workspace and --env', argv: ['--spec', '--workspace', '--env'], stderr: flagError('--env requires a value') },
  { name: '--spec over a positional spec', argv: ['positional/app-spec.json', '--env', ENV, '--spec', '@flagged/app-spec.json', '--apply', '--allow-destructive'], stderr: notFound('flagged') },
  { name: 'a positional spec when there is no --spec', argv: ['positional/app-spec.json', '--env', ENV], stderr: notFound('positional') },
];

const cwd = makeTempDir('contoso-teardown-arguments-');
// Each case is its own process: the tool ends with process.exit, so only a child shows what a maker's terminal would.
const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };

for (const c of CASES) {
  test(`teardown arguments: ${c.name} — the same words on stderr, nothing on stdout, exit 1`, () => {
    const ran = spawnSync(process.execPath, [ENTRY, ...c.argv], { cwd, env, encoding: 'utf8' });
    assert.equal(ran.stdout, '');
    // The child's working folder can be spelled as the folder made or as its real path (a linked temporary folder).
    assert.equal(ran.stderr.split(fs.realpathSync.native(cwd)).join('<cwd>').split(cwd).join('<cwd>'), c.stderr);
    assert.equal(ran.status, 1);
  });
}
