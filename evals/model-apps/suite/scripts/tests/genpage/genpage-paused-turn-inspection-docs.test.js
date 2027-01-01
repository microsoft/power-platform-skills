'use strict'; // @test area=genpage layer=root kind=behaviour
// /genpage's answer to one refusal of `genpage-upload.js --turn-id`: a paused page edit whose turn record was bound under an earlier
// build of the page compiler that does not compile pages the same way. The upload refuses it before it resends or replays anything
// (genpage-upload-prior-build-process.test.js proves that run: reads only, the record unchanged, exit 1). What happens next is up to the
// skill text in skills/genpage/SKILL.md, inside the `--turn-id` bullet: look with reads only, tell the maker what was seen, and ask
// before any write. Nothing executes that text in a test, so this file holds the parts of it that keep the maker's app safe:
//   - it is recognised by the whole prior-compiler reason at the start of the detail, for the turn that was passed, and by no other
//     refusal with the same code (the detail is product wording inside `error`, not a field of its own, and a malformed record can
//     carry the same words further along);
//   - every command it gives is one of four complete reads, as scripts/genpage.js parses them, and run as written each reads the
//     environment only and writes only the fresh inspection folder it is given - never the turn record, the base marker or the edit;
//   - the inspection folder is new and private on every run;
//   - a write is offered only when the target was read and the old outcome is settled, the other answer is to look again or stop,
//     and an unattended run stops; nothing hands on to the generic retry or to the create recovery nearby.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { main, parseCommand } = require('../../../../../../plugins/model-apps/scripts/genpage.js');
const { priorCompilerRecord, retiredCompilerRecord } = require('../../../../../../plugins/model-apps/engine/features/pages/compiler-identity.js');
const { validateTurnRecord, TURN_RECORD_FORMAT, TURN_INTENT_DOMAIN } = require('../../../../../../plugins/model-apps/engine/features/pages/page-turn-intent.js');
const { appTurnsDir } = require('../../../../../../plugins/model-apps/engine/features/pages/page-turn-store.js');
const { markerPath } = require('../../../../../../plugins/model-apps/engine/state/genpage-base.js');
const { PAGE_COMMAND_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/page-command-ports.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { runFolderRelative } = require('../helpers/run-folder.js');

const SKILL_FILE = path.join(PLUGIN_ROOT, 'skills', 'genpage', 'SKILL.md');
const LEAD = '**Refused under an earlier page compiler.**';
const TURN_BULLET = "- **`--turn-id '<guid>' --app-dir '<folder>'`**";
// The members of the page backend a read may use (engine/contract/page-command-ports.js): the environment's pages, an app's navigation and one
// page. Every other member - placeInApp, removeFromApp, delete, compilerRefresh, and any added later - is outside it, so a command that comes
// to take one fails here rather than passing a list of forbidden names it was never on.
const READS = new Set(['enumerateEnv', 'enumeratePages', 'read']);

const ENV = 'https://contoso.crm.dynamics.com';
const APP = '22222222-0000-4000-8000-0000000000bb';
const PAGE = '11111111-0000-4000-8000-000000000001';
const TURN = '6f1c2a4e-9b3d-47a1-b85c-0e2f7d914a63';
const OTHER_TURN = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SOURCE = 'export default function Page() { return null; }';

const roots = [];
function scratch(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `genpage-paused-${label}-`));
  roots.push(dir);
  return dir;
}
after(() => { for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true }); });

// The `--turn-id` bullet of SKILL.md, its indented continuation lines unindented: from its first line to the next line that is not indented
// (the next bullet, or a heading). A blank line inside it, followed by an indented paragraph, is still the bullet.
function turnBullet() {
  const lines = fs.readFileSync(SKILL_FILE, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => line.startsWith(TURN_BULLET));
  assert.ok(start >= 0, 'SKILL.md has the --turn-id bullet');
  let end = start + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) end += 1;
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1;
  return lines.slice(start, end).map((line) => line.replace(/^ {2}/, '')).join('\n');
}

// The inspection: the part of the bullet from its bold lead to the bullet's end, as one line of prose (a code span may wrap onto the next source
// line, as soft-wrapped prose does, and is read whole; Markdown renders the line break as a space).
function inspection() {
  const bullet = turnBullet();
  const at = bullet.indexOf(LEAD);
  assert.ok(at >= 0, `the --turn-id bullet has the "${LEAD}" paragraph`);
  assert.strictEqual(bullet.indexOf(LEAD, at + 1), -1, 'once');
  return { bullet, text: bullet.slice(at).replace(/\s*\n\s*/g, ' ') };
}

const spans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => ({ code: m[1], at: m.index }));
const scriptSpans = (text) => spans(text).filter(({ code }) => /^node\s/.test(code));

// A command line as PowerShell and bash both split this skill's commands: a single-quoted value is one word with nothing expanded in it, a
// double-quoted one is the script's path ("${PLUGIN_ROOT}/scripts/genpage.js"), anything else splits on spaces. Each `<…>` value is replaced by
// a representative one, so the line is parsed as a run would hand it on; a placeholder this file does not know is a failure, not a guess.
function argvOf(code, values) {
  const words = [...code.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => {
    if (m[1] !== undefined) {
      if (!/^<[^>]+>$/.test(m[1])) return m[1];
      assert.ok(Object.hasOwn(values, m[1]), `${m[1]} is a value this test knows how to fill`);
      return values[m[1]];
    }
    return m[2] !== undefined ? m[2] : m[3];
  });
  assert.strictEqual(words[0], 'node', code);
  assert.match(words[1], /^\$\{PLUGIN_ROOT\}\/scripts\/genpage\.js$/, `${code}: a genpage.js command`);
  return words.slice(2);
}

// What a command is, by what genpage.js makes of it: the read of the environment, of the published or the saved navigation, or a download.
function formOf({ verb, env, args }, inspectDir) {
  assert.strictEqual(env, ENV);
  if (verb === 'list' && args.appId === undefined) return 'environment';
  if (verb === 'list' && args.appId === APP) return args.includeUnpublished ? 'saved navigation' : 'published navigation';
  if (verb === 'download' && args.appId === undefined && args.pageIds.length === 1 && args.pageIds[0] === PAGE && args.outputDirectory === inspectDir) return 'download';
  return `${verb} ${JSON.stringify(args)}`;
}

test('the inspection sits in the --turn-id bullet, after the rule that the record, the marker and the turn id are never given up', () => {
  const { bullet: rawBullet, text } = inspection();
  const bullet = rawBullet.replace(/\s*\n\s*/g, ' ');
  const rule = 'Never delete the marker or the turn record, or drop the turn id, to get past an error.';
  assert.ok(bullet.includes(rule), 'the bullet keeps its rule');
  assert.ok(bullet.indexOf(LEAD) > bullet.indexOf(rule), 'the paragraph follows the rule it narrows');
  const words = text.trim().split(/\s+/).length;
  assert.ok(words < 320, `keep the inspection under 320 words, including commands; found ${words}`);
});

test('it is recognised by the whole prior-compiler reason at the start of the detail, for the turn that was passed - and by no other refusal', () => {
  const { text } = inspection();
  const trigger = /`GENPAGE_TURN_STATE_INCOMPLETE`[^.]+`error` starts with `([^`]+)` ([^.]+)\./.exec(text);
  assert.ok(trigger, 'the code and start of error jointly trigger the inspection');
  const [, template, turnCheck] = trigger;
  assert.match(turnCheck, /\breturned turn id\b.*\b(?:submitted id|turn id you passed)\b/i, 'the returned id must agree with the invocation');
  assert.ok(template.includes('<turn-id>'), 'the quoted start names the turn');
  const startOf = (turnId) => template.replace('<turn-id>', turnId);

  const refusal = priorCompilerRecord(TURN);
  assert.strictEqual(refusal.code, 'GENPAGE_TURN_STATE_INCOMPLETE');
  assert.ok(refusal.message.startsWith(startOf(TURN)), `the product's refusal starts with the quoted text:\n${refusal.message}`);
  // The quote ends where the detail ends; the next sentence is the tool's advice, not part of the trigger.
  assert.ok(refusal.message.startsWith(`${startOf(TURN)}. Nothing was changed by this attempt.`), 'the quote ends where the detail ends');
  assert.match(refusal.message, /Keep the record and inspect the saved page and the app's navigation.*Once you know what the paused turn changed, make a new approved edit with a new turn ID\. Do not resend the paused request\.$/);

  assert.ok(!retiredCompilerRecord(TURN).message.startsWith(startOf(TURN)), 'the retired-compiler refusal keeps its own handling');
  assert.ok(!priorCompilerRecord(OTHER_TURN).message.startsWith(startOf(TURN)), 'a refusal of another turn is not this one');
  // A malformed record can carry the same words further along: as a member's name, or as the turn it names.
  const detail = /\((.*)\)$/.exec(template)[1];
  const malformed = [
    { formatVersion: TURN_RECORD_FORMAT, [detail]: true },
    { formatVersion: TURN_RECORD_FORMAT, intentVersion: TURN_INTENT_DOMAIN, turnId: detail, operation: 'update', environmentFingerprint: 'a'.repeat(64),
      pageId: PAGE, requestSha256: 'a'.repeat(64), effectiveInputsSha256: 'a'.repeat(64), intentSha256: 'a'.repeat(64) },
  ];
  for (const record of malformed) {
    let error = null;
    try { validateTurnRecord(record, TURN); } catch (e) { error = e; }
    assert.ok(error && error.code === 'GENPAGE_TURN_STATE_INCOMPLETE', 'a malformed record is refused with the same code');
    assert.ok(error.message.includes(detail), `the malformed refusal carries the words:\n${error.message}`);
    assert.ok(!error.message.startsWith(startOf(TURN)), `and is not taken for the prior-compiler refusal:\n${error.message}`);
  }
});

test('it reads the record and the marker where the tool keeps them', () => {
  const { text } = inspection();
  const codes = spans(text).map(({ code }) => code);
  const files = { join: path.posix.join, dirname: path.posix.dirname, basename: path.posix.basename };
  assert.ok(codes.includes(`${appTurnsDir('<app-dir>', { files })}/<turn-id>.json`), 'the turn record, where the store keeps it');
  const codeFile = 'pages/renewal.page.jsx';
  const marker = codes.find((code) => code.endsWith('.genpage-base.json'));
  assert.ok(marker?.includes('<complete code-file basename>'), 'the marker takes the complete basename, not an assumed extension');
  assert.strictEqual(files.join(files.dirname(codeFile), marker.replace('<complete code-file basename>', files.basename(codeFile))),
    markerPath(codeFile, { files }), 'the template locates the marker for a non-.tsx source file');
});

test('every command it gives is one of four complete reads, as genpage.js parses them, each taking only read members of the backend', () => {
  const { text } = inspection();
  const inspectDir = path.join(os.tmpdir(), 'genpage-inspect-example');
  const values = { '<org-url>': ENV, '<app-id>': APP, '<page-id>': PAGE, '<inspect-dir>': inspectDir };
  const commands = scriptSpans(text);
  for (const { code } of commands) assert.ok(!/scripts\/(?!genpage\.js)[\w-]+\.js/.test(code), `${code}: genpage.js is the only script it names`);
  assert.ok(!/scripts\/(?!genpage\.js)[\w-]+\.js/.test(text), 'no other script is named, in a command or in prose');
  const forms = commands.map(({ code }) => {
    const command = parseCommand(argvOf(code, values));
    const ports = PAGE_COMMAND_PORTS[command.verb];
    for (const member of ports.environment) assert.ok(READS.has(member), `${command.verb} takes ${member}, which is not a read`);
    return formOf(command, inspectDir);
  });
  assert.deepStrictEqual(forms.sort(), ['download', 'environment', 'published navigation', 'saved navigation']);
});

test('run as written, the reads send only reads and write only the new inspection folder - never the record, the marker or the edit', async () => {
  const { text } = inspection();
  const appDir = scratch('app');
  const workDir = scratch('work');
  const inspectDir = scratch('inspect');
  const record = path.join(appTurnsDir(appDir, { files: path }), `${TURN}.json`);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, '{"turnId":"kept"}');
  const codeFile = path.join(workDir, PAGE, 'renewal.page.jsx');
  fs.mkdirSync(path.dirname(codeFile), { recursive: true });
  fs.writeFileSync(codeFile, `${SOURCE}\n// the edit\n`);
  fs.writeFileSync(markerPath(codeFile, { files: path }), '{"pageId":"kept"}');
  const snapshot = (dir) => {
    const out = {};
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8'); } };
    walk(dir);
    return out;
  };
  const before = { app: snapshot(appDir), work: snapshot(workDir) };

  const values = { '<org-url>': ENV, '<app-id>': APP, '<page-id>': PAGE, '<inspect-dir>': inspectDir };
  const called = [];
  for (const { code } of scriptSpans(text)) {
    const genpage = fakeGenpage({ pages: [{ pageId: PAGE, name: 'Overview', source: SOURCE, prompt: 'Show an overview' }], appPages: { [APP]: [{ pageId: PAGE, name: 'Overview' }] } });
    const emitted = [];
    await main(argvOf(code, values), {
      makeGenpageSdk: () => genpage,
      emit: (ok, payload) => emitted.push({ ok, payload }),
      usageError: (message) => assert.fail(`${code}: ${message}`),
      stderr: () => {},
      appDir,
    });
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].ok, true, `${code}: ${JSON.stringify(emitted[0].payload)}`);
    called.push(...genpage.calls.map((c) => c.method));
  }
  assert.ok(called.length > 0);
  for (const method of called) assert.ok(READS.has(method), `the backend was asked to ${method}`);
  assert.ok(called.includes('read'), 'the page itself was read');
  assert.deepStrictEqual({ app: snapshot(appDir), work: snapshot(workDir) }, before, 'the app folder, the record, the marker and the edit are as they were');
  const relative = runFolderRelative(inspectDir);
  assert.deepStrictEqual(Object.keys(snapshot(inspectDir)).map((p) => relative(path.join(inspectDir, p))).sort(), [`${PAGE}/config.json`, `${PAGE}/page.tsx`, `${PAGE}/prompt.txt`]);
});

test('the inspection folder it makes is new and private every time', () => {
  const { text } = inspection();
  assert.ok(!spans(text).some(({ code }) => /^node\s+-e\b/.test(code)), 'the skill describes folder creation instead of giving inline JavaScript');
  const commands = scriptSpans(text);
  const [firstRead] = commands;
  assert.ok(firstRead && /\blist\b/.test(firstRead.code), 'inspection begins with a list');
  // Even listing can create SDK scratch in the ordinary Node temp root if allocation falls back.
  assert.match(text.slice(0, firstRead.at), /\bprivate Node temp root\b[^.]*\boutside both trees\b[^.]*\bskip\b[^.]*\breport\b/,
    'require isolated, private scratch before the first list, or skip it and report');
  const download = commands.find(({ code }) => /\bdownload\b/.test(code));
  assert.ok(download, 'the download follows the isolation check');
  const folderStep = text.slice(commands.at(-2).at, download.at);
  assert.match(folderStep, /\bfresh\b[^.]*`mkdtemp`/, 'create an unused directory every time');
  assert.match(folderStep, /\bbefore downloading\b[^.]*\bcreated folder\b[^.]*\bprivate\b[^.]*\binherited Windows permissions\b[^.]*\boutside both\b/i,
    'verify privacy and containment of the created folder before downloading, including inherited permissions');
  assert.match(folderStep, /\botherwise\b[^.]*\bskip\b[^.]*\breport\b/, 'report unconfirmed isolation instead of downloading');

  // Exercise the documented primitive with trusted code, never evaluate instructions from Markdown.
  const root = scratch('tmp');
  const originalTrees = ['app', 'work'].map(scratch);
  const made = [1, 2].map(() => fs.mkdtempSync(path.join(root, 'genpage-inspect-')));
  assert.notStrictEqual(made[0], made[1], 'a new folder each time');
  for (const dir of made) {
    const resolved = fs.realpathSync(dir);
    assert.strictEqual(path.dirname(resolved), fs.realpathSync(root), 'in the temporary folder');
    for (const tree of originalTrees) assert.strictEqual(runFolderRelative(tree)(resolved), null, 'outside the app and edit trees');
    assert.deepStrictEqual(fs.readdirSync(dir), [], 'empty');
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(dir).mode & 0o077, 0, 'readable by its owner only');
  }
});

test('the maker is asked before any write - and only for a target that was read - and an unattended run stops', () => {
  const { text } = inspection();
  const choice = text.indexOf('Review a new edit from the saved page');
  const fallback = text.indexOf('Check again', choice);
  assert.ok(choice >= 0 && fallback > choice, 'a reviewed edit and a separate recheck choice');
  // A successful read confirms the target, not the outcome. Both are prerequisites to offering a new edit.
  const condition = text.slice(text.lastIndexOf(' If ', choice), choice);
  for (const word of ['downloaded', 'saved navigation']) assert.ok(condition.includes(word), `the condition needs "${word}": ${condition}`);
  assert.match(condition, /\bold outcome (?:is|has been) resolved\b/, 'a readable target is not enough to offer an edit');
  assert.match(condition, /\bask\b/, 'the eligible edit is a choice, not an instruction to proceed');
  const otherwise = text.indexOf('Otherwise', choice);
  assert.ok(otherwise > choice && otherwise < fallback, 'every other case can recheck or stop, not edit');
  assert.match(text.slice(choice, otherwise), /Leave it unchanged/);
  assert.match(text.slice(fallback), /Leave it unchanged/);
  // All SDK inspection commands precede the question; nothing after it runs a command.
  for (const { code, at } of spans(text).filter((s) => s.code.startsWith('node '))) assert.ok(at < choice, `${code} is run before the question`);
  // The one place work is handed on is the ordinary edit, after the maker chose it.
  assert.deepStrictEqual([...new Set([...text.matchAll(/`?([\w-]+\.md)`?/g)].map((m) => m[1]))], ['edit-flow.md']);
  const handoff = text.slice(choice, otherwise);
  assert.match(handoff, /\bonly (?:after the maker chooses|on consent to) review\b[^.]+`edit-flow\.md`/i, 'only affirmative consent starts the ordinary edit');
  assert.match(handoff, /\bfresh base\b[^.]*\breview\b[^.]*\bshared-page\b/, 'a fresh base and the normal safeguards are still required');
  // An unattended run reports and stops: the last sentence, with no command in it.
  const unattended = text.lastIndexOf('**Unattended:**');
  assert.ok(unattended > fallback, 'the unattended rule overrides both choices');
  const last = text.slice(unattended);
  assert.match(last, /\breport\b[^.]*\bstop\b/);
  assert.match(last, /\b(?:choose nothing|no approval (?:is )?assumed)\b/);
  assert.strictEqual(spans(last).length, 0);
});

test('it hands on to no other recovery: the generic retry is set aside, the create recovery is not named, and the paused command is not run again', () => {
  const { text } = inspection();
  const skill = fs.readFileSync(SKILL_FILE, 'utf8').replace(/\r\n/g, '\n');
  // The leads of the lost-answer list and the Phase 6 headings around it, read from SKILL.md itself: each is a way on this refusal must not take.
  const lost = skill.slice(skill.indexOf('**A write whose answer was lost is never sent again blindly.**'), skill.indexOf('#### Drafts, the pages lease, and a compiler refresh'));
  const leads = [...lost.matchAll(/^- \*\*(.+?)\*\*/gm)].map((m) => m[1].replace(/`/g, ''));
  assert.ok(leads.length >= 4, 'the lost-answer list is where it was');
  const headings = [...skill.matchAll(/^#### (.+)$/gm), ...skill.matchAll(/^\*\*(A create that did not finish)\.\*\*/gm)].map((m) => m[1]);
  const plain = text.replace(/`/g, '');
  for (const name of [...leads.filter((lead) => lead !== '"outcome": "nothing"'), ...headings]) {
    assert.ok(!plain.includes(name), `it does not send the maker to "${name}"`);
  }
  // `"outcome": "nothing"` appears once: where it is read as this retry only and its usual retry advice is set aside.
  const mentions = [...plain.matchAll(/"outcome": "nothing"/g)];
  assert.strictEqual(mentions.length, 1);
  const sentenceAround = (index) => plain.slice(plain.lastIndexOf('. ', index) + 2, plain.indexOf('. ', index) + 1);
  const outcome = sentenceAround(mentions[0].index);
  assert.match(outcome, /\b(?:this retry only|only (?:to )?this retry)\b/i, 'nothing describes only the refused upload');
  assert.match(outcome, /\b(?:override|ignore|skip)\b[^.]*\bretry\b|\bretry advice\b[^.]*\bdoes not apply\b/i, 'this refusal overrides generic retry');
  assert.match(plain, /\bthis retry (?:did not|didn't) resend\b/i);
  assert.match(plain, /\b(?:earlier|first|competing|another)\b[^.]*\bmay have written\b/i, 'other attempts may have written');
  const prohibitions = [...plain.matchAll(/(?:^|\.\s+)(?:never|do not|don't)\b[^.]+/gi)].map(([clause]) => clause);
  assert.ok(prohibitions.some((clause) => /\b(?:resend|retry)\b/i.test(clause)), 'an explicit stop, not just a description of the retry');
  assert.ok(prohibitions.some((clause) => /\b(?:replace|new|substitute)\b[^.]*\bturn id\b/i.test(clause)), 'do not substitute a turn id');
  assert.ok(prohibitions.some((clause) => [/\b(?:change|edit)\b/i, /\bmove\b/i, /\bdelete\b/i, /\brecord\b/i, /\bmarker\b/i].every((re) => re.test(clause))),
    'do not change, move or delete either original file');
  assert.match(plain, /\b(?:no|never offer|do not offer)\s+(?:a\s+)?compiler refresh\b/i);
});
