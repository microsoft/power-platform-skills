'use strict';
// Inputs the command line must answer exactly as it did before requests went through the engine's admission (the input snapshot,
// the shape check and the closed plan options). Each case is a file a maker could hand the dispatcher. Its recorded answer
// (golden/engine-cli-parity.json) is what scripts/modelapps.js printed at commit 680b4aaa, the last commit before admission existed:
// recorded by running that commit's dispatcher, through runCase() with its plugin folder as the root, on these same inputs — never by
// running this branch. Only line endings are normalized.
//
//   proto   a spec whose JSON has an own "__proto__" key: JSON.parse makes it an own data property, and the copy keeps it one
//   deep    valid JSON 135 levels deep: under `local` the input budget counts nodes, not depth (engine/profiles/local.json)
//   plan    a raw offline plan with options.profile "structural", which runBuildCommand takes for a dry run

const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(PLUGIN_ROOT);

function cases() {
  const spec = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json'), 'utf8'));
  const text = JSON.stringify(spec);
  let deep = '"leaf"';
  for (let i = 0; i < 135; i++) deep = `[${deep}]`;
  return {
    proto: { files: { 'spec.json': text.replace(/^\{/, '{"__proto__":{"label":"fixture"},') }, argv: ['spec.validate', '--spec', '@spec.json'] },
    deep: { files: { 'spec.json': text.replace(/^\{/, `{"x":${deep},`) }, argv: ['spec.validate', '--spec', '@spec.json'] },
    plan: {
      files: {
        'input.json': JSON.stringify({
          env: 'https://contoso.crm.dynamics.com', spec, workspaceDir: '.maker-workspace', options: { livePlan: false, profile: 'structural' },
        }),
      },
      argv: ['app.plan', '--input', '@input.json'],
    },
  };
}

/** Run one case through the dispatcher of the plugin at `pluginRoot`, in a fresh folder that holds only the case's files. */
function runCase(pluginRoot, { files, argv }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modelapps-cli-parity-'));
  try {
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    const r = spawnSync(process.execPath, [path.join(pluginRoot, 'scripts', 'modelapps.js'), ...argv], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    const eol = (s) => String(s).replace(/\r\n/g, '\n');
    return { code: r.status, stdout: eol(r.stdout), stderr: eol(r.stderr) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { PLUGIN, cases, runCase };
