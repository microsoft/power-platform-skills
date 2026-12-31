'use strict';
// The second half of build.js, run from the files of the commit a package is built of: writes the package and its manifest.
//
//   node .github/hosting-package/assemble.js --commit <40 characters> --out <folder>
//
// `--commit` is only written down here; build.js is what makes sure the files are that commit's. Text is written with LF line ends, and
// nothing that differs between two machines or two runs is written, so the bytes depend on the sources alone.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const PLUGIN = path.join(ROOT, 'plugins', 'model-apps');
const VENDOR = path.join(PLUGIN, 'scripts', 'vendor');
const text = (...parts) => fs.readFileSync(path.join(...parts), 'utf8').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
const json = (...parts) => JSON.parse(text(...parts));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// The SDK file as it was vendored, and only that one: its record names the bytes (scripts/_vendor-build/build-sdk.js).
function vendored(name, provenance) {
  const bytes = fs.readFileSync(path.join(VENDOR, name));
  const record = provenance.files[name];
  if (!record || record.sha256 !== sha256(bytes) || record.bytes !== bytes.length) throw new Error(`${name} is not the file its provenance record names`);
  return bytes;
}

// Each file of the package but the manifest: [id, role, file, contents, code].
function artifacts(provenance) {
  const { bundleEngine } = require(path.join(PLUGIN, 'scripts', 'host', 'bundle-engine.js'));
  const schema = require('./engine-schema.js');
  if (schema.committed() !== schema.render()) throw new Error(`engine-schema.json is not what the engine says: run \`${schema.COMMAND}\` and commit it`);
  const { code, modules } = bundleEngine();
  const guide = (id, file) => [`guide.${id}`, 'guide', `guides/${path.basename(file)}`, text(PLUGIN, file), false];
  const conformance = { ...json(__dirname, 'cases.json'), hashExamples: json(__dirname, 'hash-examples.json'), portable: json(__dirname, 'portable-cases.json').cases, portableRunner: text(__dirname, 'portable-runner.js') };
  return [
    ['engine', 'engine', 'engine/engine.js', code, true],
    // Where each module starts in engine.js, so that a line of the script can be found in the public source.
    ['engine-modules', 'sourceMap', 'engine/modules.json', `${JSON.stringify(modules.map(({ path: file, line }) => ({ path: `plugins/model-apps/engine/${file}`, line })), null, 1)}\n`, false],
    ['sdk-core', 'sdk', 'sdk/cds-maker-sdk.core.cjs', vendored('cds-maker-sdk.core.cjs', provenance), true],
    ['engine-schema', 'schema', 'schema/engine-schema.json', schema.render(), false],
    guide('authoring-flow', 'references/authoring-flow.md'),
    guide('app-spec-schema', 'references/app-spec-schema.md'),
    guide('app-spec-schema-advanced', 'references/app-spec-schema-advanced.md'),
    guide('support-desk-sample', 'samples/app-spec.support-desk.json'),
    ['notices', 'notices', 'NOTICES.txt', `The engine, the guides and the SDK are published under this license:\n\n${text(ROOT, 'LICENSE').trim()}\n\n${vendored('cds-maker-sdk.notices.txt', provenance).toString('utf8')}`, false],
    ['conformance', 'conformance', 'conformance/cases.json', `${JSON.stringify(conformance, null, 1)}\n`, false],
  ];
}

function assemble(commit, out) {
  const provenance = json(VENDOR, 'cds-maker-sdk.provenance.json');
  const listed = artifacts(provenance).map(([id, role, file, contents, code]) => {
    const bytes = Buffer.from(contents);
    const at = path.join(out, ...file.split('/'));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, bytes);
    return { id, role, file, bytes: bytes.length, sha256: sha256(bytes), code };
  });
  const { manifestOf, packageProblems } = require('./manifest.js');
  const manifest = `${JSON.stringify(manifestOf({ commit, pluginVersion: json(PLUGIN, '.plugin', 'plugin.json').version, sdkCommit: provenance.commit, artifacts: listed }), null, 1)}\n`;
  fs.writeFileSync(path.join(out, 'manifest.json'), manifest);
  const problems = packageProblems(out);
  if (problems.length) throw new Error(`the package is not right:\n  ${problems.join('\n  ')}`);
  return { release: JSON.parse(manifest).package.release, sha256: sha256(manifest) };
}

if (require.main === module) {
  const [, commit, , out] = process.argv.slice(2);
  try {
    const { release, sha256: hash } = assemble(commit, path.resolve(out));
    process.stdout.write(`${release}\nmanifest.json sha256 ${hash}\n`);
  } catch (error) {
    process.stderr.write(`hosting package: ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { assemble };