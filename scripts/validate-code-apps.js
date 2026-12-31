#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN = path.join(ROOT, 'plugins', 'code-apps');
const SKILLS = [
  'add-azuredevops', 'add-connector', 'add-datasource', 'add-dataverse',
  'add-excel', 'add-mcscopilot', 'add-office365', 'add-onedrive',
  'add-sharepoint', 'add-teams', 'add-workiq', 'create-code-app',
  'deploy', 'list-connections', 'report-issue',
];
const SPEC_FIELDS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);

function readPackageFile(file) {
  const relative = path.relative(fs.realpathSync(PLUGIN), fs.realpathSync(file));
  assert.ok(relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
    `${file} must remain inside the plugin`);
  assert.ok(fs.lstatSync(file).isFile(), `${file} must be a regular file`);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function parseYamlString(name, key, raw) {
  if (raw.startsWith('"')) {
    assert.match(raw, /^"(?:[^"\\]|\\.)*"$/, `${name} metadata.${key} must be one double-quoted string`);
    return JSON.parse(raw);
  }
  if (raw.startsWith("'")) {
    assert.match(raw, /^'(?:[^']|'')*'$/, `${name} metadata.${key} must be one single-quoted string`);
    return raw.slice(1, -1).replaceAll("''", "'");
  }
  // Plain YAML scalars such as booleans, null, and numbers are not strings; quote values YAML would coerce.
  assert.doesNotMatch(raw, /^(?:true|false|null|~|-?\d+(?:\.\d+)?)$/i, `${name} metadata.${key} must be a string`);
  assert.ok(raw !== '' && !/^[{\[&*!|>'"%@`#]/.test(raw), `${name} metadata.${key} must be a string scalar`);
  return raw;
}

// Parse the small YAML subset used by SKILL.md frontmatter: top-level scalars, folded descriptions,
// and the standard string-to-string metadata mapping. Top-level fields outside the Agent Skills spec
// are rejected so a portable plugin never ships a skill that strict clients refuse to load.
function parseSkillFrontmatter(name, frontmatter) {
  const topLevel = new Map();
  const metadata = new Map();
  let current = null;
  for (const line of frontmatter.split('\n')) {
    if (line.startsWith(' ')) {
      if (current === 'metadata') {
        const entry = /^  ([A-Za-z][A-Za-z0-9-]*): (.+)$/.exec(line);
        assert.ok(entry, `${name} metadata must be a mapping of string keys to string values`);
        assert.ok(!metadata.has(entry[1]), `${name} metadata repeats ${entry[1]}`);
        metadata.set(entry[1], parseYamlString(name, entry[1], entry[2]));
      } else {
        assert.ok(current === 'description' && /^[>|][+-]?$/.test(topLevel.get('description') || ''),
          `${name} has unexpected indented frontmatter content`);
      }
      continue;
    }
    if (line === '') continue;
    const field = /^([A-Za-z][A-Za-z0-9-]*):(?: (.*))?$/.exec(line);
    assert.ok(field, `${name} has malformed frontmatter line '${line}'`);
    const [, key, value = ''] = field;
    assert.ok(SPEC_FIELDS.has(key), `${name} contains non-spec frontmatter field '${key}'`);
    assert.ok(!topLevel.has(key), `${name} repeats frontmatter field '${key}'`);
    topLevel.set(key, value);
    current = key;
    if (key === 'metadata') assert.equal(value, '', `${name} metadata must be a string mapping`);
  }
  return { topLevel, metadata };
}

function validate() {
  const manifest = JSON.parse(readPackageFile(path.join(PLUGIN, 'plugin.json')));
  assert.equal(manifest.name, 'code-apps-preview', 'preserve the installed plugin identity');
  const marketplace = JSON.parse(fs.readFileSync(path.join(ROOT, 'marketplace.json'), 'utf8'));
  const codex = JSON.parse(fs.readFileSync(path.join(ROOT, '.agents', 'plugins', 'marketplace.json'), 'utf8'));
  assert.equal(codex.name, marketplace.name, 'preserve the marketplace identity');
  // Only Code Apps is adapted here. Listing siblings would imply portable packages they do not supply.
  assert.equal(codex.plugins.length, 1, 'the Codex catalog must expose only Code Apps');
  assert.equal(codex.plugins[0].name, manifest.name);
  assert.deepEqual(codex.plugins[0].source, { source: 'local', path: './plugins/code-apps' });

  const skills = fs.readdirSync(path.join(PLUGIN, 'skills')).sort();
  assert.deepEqual(skills, SKILLS, 'preserve all 15 skill names');
  for (const name of skills) {
    const file = path.join(PLUGIN, 'skills', name, 'SKILL.md');
    const text = readPackageFile(file);
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(frontmatter, `${name} must have YAML frontmatter`);
    const { topLevel, metadata } = parseSkillFrontmatter(name, frontmatter[1]);
    assert.equal(topLevel.get('name'), name, `${name} must match its directory`);
    assert.ok(topLevel.get('description'), `${name} must have a description`);
    const tools = topLevel.get('allowed-tools');
    assert.ok(tools, `${name} must retain its tool declaration`);
    assert.ok(tools.split(',').every((tool) => /^[A-Za-z][A-Za-z0-9]*$/.test(tool.trim())),
      `${name} must use the existing comma-separated tool format`);
    assert.equal(metadata.get('user-invocable'), 'true', `${name} must remain user-invocable through metadata`);
    assert.match(metadata.get('model') || '', /^(sonnet|opus|haiku)$/, `${name} must retain its model declaration through metadata`);
    if (name === 'report-issue') {
      assert.equal(metadata.get('argument-hint'), '[optional: brief description of the bug]',
        `${name} must retain its argument hint through metadata`);
    }
  }

  const agent = 'code-app-architect';
  assert.deepEqual(fs.readdirSync(path.join(PLUGIN, 'agents')), [`${agent}.md`]);
  assert.deepEqual(fs.readdirSync(path.join(PLUGIN, 'com.github.copilot', 'agents')), [`${agent}.agent.md`]);
  const legacy = readPackageFile(path.join(PLUGIN, 'agents', `${agent}.md`));
  const native = readPackageFile(path.join(PLUGIN, 'com.github.copilot', 'agents', `${agent}.agent.md`));
  assert.equal(native, legacy.replaceAll('../shared/', '../../shared/').replaceAll('../skills/', '../../skills/'),
    'the Copilot architect must match the legacy architect except for relative paths');
  assert.deepEqual(
    JSON.parse(readPackageFile(path.join(PLUGIN, 'com.github.copilot', 'hooks', 'hooks.json'))),
    JSON.parse(readPackageFile(path.join(PLUGIN, 'hooks.json'))),
    'portable Copilot hooks must preserve the existing native hook configuration');
  for (const file of ['hooks.json', 'hooks/hooks.json', 'com.github.copilot/hooks/hooks.json']) {
    assert.deepEqual(JSON.parse(readPackageFile(path.join(PLUGIN, file))).hooks, {},
      'Code Apps must not intercept unrelated tool calls');
  }

  function checkResources(directory) {
    assert.ok(fs.lstatSync(directory).isDirectory(), `${directory} must be a regular directory`);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      assert.ok(!entry.isSymbolicLink(), `${file} must not be a symbolic link`);
      if (entry.isDirectory()) {
        checkResources(file);
      } else if (entry.name.endsWith('.md')) {
        const text = readPackageFile(file);
        assert.ok(!/\$\{(?:CLAUDE_)?PLUGIN_ROOT\}/.test(text), `${file} must use document-relative resource paths`);
        for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
          if (target.startsWith('./') || target.startsWith('../')) {
            readPackageFile(path.resolve(path.dirname(file), target.split('#')[0]));
          }
        }
      }
    }
  }
  for (const directory of ['skills', 'shared', 'agents', 'com.github.copilot']) {
    checkResources(path.join(PLUGIN, directory));
  }
}

try {
  validate();
  console.log('Code Apps skill metadata, agent copies, catalog, and resource paths are valid.');
} catch (error) {
  console.error(`Code Apps compatibility check failed: ${error.message}`);
  process.exitCode = 1;
}
