'use strict';
// The committed record of what the build before the data fix's batch journal did (../fixtures/data-fix-parity-base.json), read by
// the parity test (../data-fix-batch-journal-parity.test.js). CI has a record for each cell and does not fetch the earlier build.
//
// The earlier build is identified by its TREE (BASE_TREE): that is the fact the record and the test verify. A commit id is only where
// the tree is fetched from (BASE_COMMIT, a published commit holding it): commit ids are rewritten when a branch is published or a pull
// request is squash-merged, a tree id is not. A commit whose tree is another one is refused, never taken.
//
// A system (platform and Node major version) the record has no entry for runs the earlier build live and PRINTS the entry it would
// commit, between two fixed marker lines (blockOf); the entry is taken from that output, merged into the record (`--add <log>...`
// below) and committed - after which that system compares against the record and needs no earlier build at all. The block:
//
//   ===== data-fix-parity-base entry linux node20 begin =====
//   data-fix-parity|{"platform":"linux","node":"node20","cases":{...|
//   data-fix-parity|...the next 1,000 characters of the same compact JSON...|
//   ===== data-fix-parity-base entry linux node20 end: 312 lines, sha256 <64 hex of the JSON> =====
//
// Each line is a slice of the entry's compact JSON between `data-fix-parity|` and a final `|` (so a log that trims trailing white
// space, or prefixes each line with a time stamp or a reporter's indent, loses nothing); the end line's count and digest are checked
// when it is read back. The entry holds only what the record holds - paths under `<root>`, `<plugin>`, `<app>`, `<tmp>`,
// `<system-root>` - and is not printed when it holds this machine's home, working, temporary or checkout folder, its user name or
// its host name; at most LIMIT characters of JSON are printed.
//
//   node scripts/tests/helpers/data-fix-parity-record.js --needs-base   prints `needed` or `recorded` for this system
//   node scripts/tests/helpers/data-fix-parity-record.js --add <log>... merges every entry printed in the logs into the record
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BASE_TREE = 'a3dce305a744aa7211522bab7b460c093fa4bfc0';
const BASE_COMMIT = 'ae4b8eaa1ef8c5abb5076081621626f7fd67ec7b';
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'data-fix-parity-base.json');
const RECORD_COMMAND = 'node scripts/tests/cli/data-fix-batch-journal-parity.test.js --write';
const NODE = `node${process.versions.node.split('.')[0]}`;
const CHECKOUT = path.resolve(__dirname, '..', '..', '..', '..', '..', '..');
const RECORD = { marker: 'data-fix-parity-base entry', tag: 'data-fix-parity|' };
// Keep CI diagnostics out of --add: only the earlier build's capture can update the record.
const TRACES = { marker: 'data-fix-parity-traces entry', tag: 'data-fix-parity-traces|' };
const CHUNK = 1000;
const LIMIT = 1 << 20;

const readRecord = (file = FIXTURE) => JSON.parse(fs.readFileSync(file, 'utf8'));
// A system needs the earlier build unless the record holds its platform's cases and its Node major's looks at the disk.
const needsBase = (record, platform = process.platform, node = NODE) => !(record.platforms[platform] && record.platforms[platform].probes[node]);

function git(args) {
  return spawnSync('git', args, { cwd: __dirname, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
}
// The earlier build's plugin folder, extracted from `commit` once its tree is checked to be BASE_TREE (cli-differential.js extractTree).
function baseBuild(commit = BASE_COMMIT, cacheRoot) {
  const r = git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
  if (r.status !== 0) throw new Error(`the earlier build's commit ${commit} is not in this clone; fetch it: git fetch --no-tags --depth=1 origin ${commit}`);
  const full = r.stdout.trim();
  const tree = git(['rev-parse', '--verify', `${full}^{tree}`]).stdout.trim();
  if (tree !== BASE_TREE) throw new Error(`commit ${full} holds tree ${tree}, not the earlier build's tree ${BASE_TREE}`);
  return require('./cli-differential.js').extractTree(full, cacheRoot).plugin;
}

// The record with `entry` ({ cases, probes }) as the cases of `platform` and the looks at the disk of `node`. A platform the record
// already has must have run its cases the same: only the looks at the disk differ between Node major versions.
function merged(record, platform, node, entry) {
  const was = record.platforms[platform];
  if (was && JSON.stringify(was.cases) !== JSON.stringify(entry.cases)) {
    throw new Error(`the earlier build ran otherwise on ${node} than the record of ${platform} says`);
  }
  const probes = { ...(was ? was.probes : {}), [node]: entry.probes };
  return { base: BASE_COMMIT, baseTree: BASE_TREE, command: RECORD_COMMAND, platforms: { ...record.platforms, [platform]: { cases: entry.cases, probes } } };
}
// The record as committed: one look at the disk a line, ["lstatSync", "<tmp>/..."].
function formatRecord(record) {
  const text = JSON.stringify(record, null, 1).replace(/\[\n\s*("(?:[^"\\\n]|\\.)*"),\n\s*("(?:[^"\\\n]|\\.)*")\n\s*\]/g, '[$1, $2]');
  return `${text}\n`;
}

// What of this machine an entry must not hold: each folder as this system spells it, with `/`, and as a JSON string escapes it.
function machineFacts() {
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    user = process.env.USER || process.env.USERNAME || '';
  }
  return { folders: { home: os.homedir(), working: process.cwd(), temporary: os.tmpdir(), checkout: CHECKOUT }, user, host: os.hostname() };
}
function machineSpecific(text, facts = machineFacts()) {
  const low = text.toLowerCase();
  const found = [];
  for (const [kind, folder] of Object.entries(facts.folders)) {
    if (!folder || folder.length < 4) continue;
    const forms = [folder, folder.replace(/\\/g, '/')].flatMap((p) => [p, JSON.stringify(p).slice(1, -1)]);
    if (forms.some((f) => low.includes(f.toLowerCase()))) found.push(`the ${kind} folder`);
  }
  if (facts.user && facts.user.length >= 3) {
    const name = facts.user.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:/|\\\\\\\\)${name}(?:/|\\\\\\\\|"|$)`).test(low)) found.push('the user name');
  }
  if (facts.host && facts.host.length >= 4 && low.includes(facts.host.toLowerCase())) found.push('the host name');
  return found;
}

const digestOf = (text) => crypto.createHash('sha256').update(text).digest('hex');
function frame({ marker, tag }, platform, node, json) {
  const lines = [];
  for (let at = 0; at < json.length; at += CHUNK) lines.push(`${tag}${json.slice(at, at + CHUNK)}|`);
  const name = `===== ${marker} ${platform} ${node}`;
  return [`${name} begin =====`, ...lines, `${name} end: ${lines.length} lines, sha256 ${digestOf(json)} =====`, ''].join('\n');
}

// The block printed for `entry`; throws, printing nothing, when the entry is over LIMIT or holds something of this machine.
function blockOf(platform, node, entry, facts = machineFacts()) {
  const json = JSON.stringify({ platform, node, cases: entry.cases, probes: entry.probes });
  if (json.length > LIMIT) throw new Error(`the entry of ${platform} ${node} is ${json.length} characters, over ${LIMIT}: not printed`);
  const found = machineSpecific(json, facts);
  if (found.length) throw new Error(`the entry of ${platform} ${node} holds ${found.join(', ')} of this machine: not printed`);
  return frame(RECORD, platform, node, json);
}

// Only paths under a root the recorder substituted are safe to print, including the Node 20 Windows long-path form //?/<root>/...
// A diagnostic that cannot be printed safely must not change the result of the comparison.
const PORTABLE_PATH = /^(?:\/\/\?\/)?<(?:app|helpers|plugin|root|system-root|tmp)>(?:\/[^:\\]*)?$/;
function traceBlockOf(node, name, candidate, before) {
  const portable = (probes) => probes.every(([, target]) =>
    PORTABLE_PATH.test(target) && !target.split('/').includes('..') && !/\bS-\d+(?:-\d+){2,}\b/i.test(target));
  if (!portable(candidate) || !portable(before)) return null;
  const json = JSON.stringify({ platform: 'win32', node, name, candidate, before });
  if (json.length > LIMIT || machineSpecific(json).length) return null;
  return frame(TRACES, 'win32', node, json);
}

// Every entry printed in a log, read back: anything before a marker or the tag on a line (a time stamp, an indent) is not part of it.
function readFrames(log, { marker: label, tag }) {
  const markerPattern = new RegExp(`===== ${label} (\\S+) (\\S+) (begin|end: (\\d+) lines, sha256 ([0-9a-f]{64})) =====`);
  const out = [];
  let open = null;
  for (const line of String(log).split(/\r?\n/)) {
    const marker = markerPattern.exec(line);
    if (marker && marker[3] === 'begin') {
      if (open) throw new Error(`the entry of ${open.platform} ${open.node} has no end line`);
      open = { platform: marker[1], node: marker[2], parts: [] };
    } else if (marker) {
      if (!open || open.platform !== marker[1] || open.node !== marker[2]) throw new Error(`an end line of ${marker[1]} ${marker[2]} without its begin line`);
      const json = open.parts.join('');
      if (open.parts.length !== Number(marker[4]) || digestOf(json) !== marker[5]) throw new Error(`the entry of ${open.platform} ${open.node} is not the one printed (lines or digest differ)`);
      const entry = JSON.parse(json);
      if (entry.platform !== open.platform || entry.node !== open.node) throw new Error(`the entry of ${open.platform} ${open.node} names another system`);
      out.push(entry);
      open = null;
    } else if (open) {
      const at = line.indexOf(tag);
      const end = line.lastIndexOf('|');
      if (at < 0 || end < at + tag.length) throw new Error(`a line of the entry of ${open.platform} ${open.node} is not one of its parts`);
      open.parts.push(line.slice(at + tag.length, end));
    }
  }
  if (open) throw new Error(`the entry of ${open.platform} ${open.node} has no end line`);
  return out;
}
const blocksIn = (log) => readFrames(log, RECORD);
const traceBlocksIn = (log) => readFrames(log, TRACES);

if (require.main === module) {
  const [flag, ...rest] = process.argv.slice(2);
  if (flag === '--needs-base' && !rest.length) {
    process.stdout.write(`${needsBase(readRecord()) ? 'needed' : 'recorded'}\n`);
  } else if (flag === '--add' && rest.length) {
    let record = readRecord();
    for (const log of rest) {
      const entries = blocksIn(fs.readFileSync(log, 'utf8'));
      if (!entries.length) throw new Error(`${log} holds no entry`);
      for (const e of entries) record = merged(record, e.platform, e.node, e);
    }
    fs.writeFileSync(FIXTURE, formatRecord(record));
  } else {
    process.stderr.write('usage: data-fix-parity-record.js --needs-base | --add <log>...\n');
    process.exitCode = 2;
  }
}

module.exports = { BASE_TREE, BASE_COMMIT, FIXTURE, RECORD_COMMAND, NODE, readRecord, needsBase, baseBuild, merged, formatRecord, machineFacts, machineSpecific, blockOf, blocksIn, traceBlockOf, traceBlocksIn };
