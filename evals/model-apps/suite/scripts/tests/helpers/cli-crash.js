'use strict';
// The crash cases of cli-crash-stderr.test.js: how a command is run on one App Spec from the recorded corpus, and which part of
// its uncaught-exception report is pinned. A helper so the recording can be made with the same code from a checkout of an
// earlier commit (pass that checkout's plugin folder as pluginRoot).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { readCorpus } = require('./app-spec-contract-corpus.js');

let corpus;
const corpusSpec = (index) => (corpus || (corpus = readCorpus().specs))[index];

/**
 * The part of an uncaught-exception report that the command decides. Node prints, for an error thrown from a file:
 *   <file>:<line>
 *   <the source line>
 *   <spaces>^
 *   <blank>
 *   TypeError: (e.columns || []).map is not a function
 *       at dataModelSection (<file>:19:36)
 *       at … up to Error.stackTraceLimit (10) frames …
 *   <blank>
 *   Node.js v22.x.y
 * The frames name every function and line:column on the call path from the command's `main` down through the engine; any edit
 * to any file on that path renumbers them, and their tail is Node's own loader, which differs between Node releases. They are
 * diagnostics for whoever reads the trace, not output a caller can depend on, so they and the version line are dropped. The
 * first line's path is made relative to the plugin, with `/` separators, so the recording holds on any checkout location and OS;
 * CRLF becomes LF because a CRLF checkout puts a `\r` on the printed source line.
 * @param {string} stderr
 * @param {string} pluginRoot the plugin folder the command ran from
 */
function pinCrash(stderr, pluginRoot) {
  const lines = String(stderr)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !/^ {4}at /.test(line) && !/^Node\.js v\d/.test(line));
  for (const root of [pluginRoot, pluginRoot.replace(/\\/g, '/')]) {
    if (lines[0] && lines[0].startsWith(root)) {
      lines[0] = `<PLUGIN>${lines[0].slice(root.length).replace(/\\/g, '/')}`;
      break;
    }
  }
  return lines.join('\n');
}

const COMMANDS = {
  'preview-app': { script: 'preview-app.js', argv: [] },
  'preview-form': { script: 'preview-form.js', argv: [] },
  lint: { script: 'lint-app-spec.js', argv: [] },
  'lint-json': { script: 'lint-app-spec.js', argv: ['--json'] },
};

/**
 * Run one command on one corpus spec, from `pluginRoot` (this plugin, or a checkout of an earlier commit when recording).
 * @returns {{ exit: number | null, stdout: string, stderr: string }}
 */
function runCrashCase(command, corpusIndex, pluginRoot, workDir) {
  const { script, argv } = COMMANDS[command];
  const file = path.join(workDir, `spec-${corpusIndex}.json`);
  fs.writeFileSync(file, corpusSpec(corpusIndex));
  const r = spawnSync(process.execPath, [path.join(pluginRoot, 'scripts', script), '--spec', `@${file}`, ...argv], {
    cwd: pluginRoot,
    encoding: 'utf8',
    // A rollout flag in the developer's shell must not change what the commands do here.
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GENPAGE_ENABLE_/i.test(key))),
  });
  return { exit: r.status, stdout: r.stdout.replace(/\r\n/g, '\n'), stderr: pinCrash(r.stderr, pluginRoot) };
}

module.exports = { pinCrash, runCrashCase, COMMANDS };
