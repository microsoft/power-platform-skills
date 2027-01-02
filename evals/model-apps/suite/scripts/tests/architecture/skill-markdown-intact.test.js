'use strict'; // @test area=architecture layer=root kind=guard
// The skill and agent texts are what the model reads to run a build. An edit that splices two lines into one can cut a
// sentence mid-span and lose the text between (a teardown paragraph once lost "`--allow-destructive` is required for
// `teardown --apply`" that way) while every phrase-pinning test still passes. Such a cut almost always leaves an inline code span
// or a bold run open, so every prose paragraph must close what it opens — code spans, bold runs and parentheses (counted outside code
// spans, where a literal `(` is quoted). Fenced code is skipped; a paragraph ends at a blank
// line, a heading, a table row or a list item, so a span that legitimately wraps onto the next line of the same paragraph is fine.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.join(PLUGIN_ROOT);

function markdownFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return markdownFiles(full);
    return entry.name.endsWith('.md') ? [full] : [];
  });
}

// A code span opens with a run of back-ticks and closes at the next run of the same length (CommonMark), so "` ``` `" is one span.
// Returns the prose with every closed span removed, or null when a span is left open.
function outsideCode(body) {
  let prose = '';
  let at = 0;
  for (let open = body.indexOf('`', at); open !== -1; open = body.indexOf('`', at)) {
    const run = /^`+/.exec(body.slice(open))[0];
    const close = new RegExp(`(?<!\`)${run}(?!\`)`, 'g');
    close.lastIndex = open + run.length;
    const end = close.exec(body);
    if (!end) return null;
    prose += body.slice(at, open);
    at = end.index + run.length;
  }
  return prose + body.slice(at);
}

function unclosed(text) {
  const found = [];
  let para = [];
  let start = 0;
  let fenced = false;
  const flush = () => {
    const prose = outsideCode(para.join('\n'));
    const count = (re) => (prose.match(re) || []).length;
    if (prose === null || count(/\*\*/g) % 2 || count(/\(/g) !== count(/\)/g)) found.push(`line ${start + 1}: ${para[0].trim().slice(0, 80)}`);
    para = [];
  };
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*```/.test(line)) { flush(); fenced = !fenced; return; }
    if (fenced) return;
    if (line.trim() === '') { flush(); return; }
    if (/^\s*([-*]|\d+\.)\s|^\s*#|^\s*\|/.test(line)) flush();
    if (!para.length) start = i;
    para.push(line);
  });
  flush();
  return found;
}

test('every prose paragraph of the skill and agent texts closes the code spans, bold runs and parentheses it opens', () => {
  const files = ['skills', 'agents'].flatMap((dir) => markdownFiles(path.join(PLUGIN, dir)));
  assert.ok(files.some((f) => f.endsWith(path.join('app-builder', 'SKILL.md'))), 'the app-builder skill is among the texts checked');
  const damaged = files.flatMap((file) => unclosed(fs.readFileSync(file, 'utf8')).map((where) => `${path.relative(PLUGIN, file)} ${where}`));
  assert.deepStrictEqual(damaged, []);
});

test('the paragraph check finds a span cut by a spliced line, and passes the same text whole', () => {
  const whole = 'add `--apply\n--allow-destructive` to delete (`--clear-workspace` also prunes `.maker-workspace/`), inside a fenced ` ``` ` block.\n**`--allow-destructive` is required** — or it\nrefuses.';
  assert.deepStrictEqual(unclosed(whole), []);
  assert.deepStrictEqual(unclosed('add `--apply\n--allow-destructive` to delete (`--clear-workspace` also prunes `.maker-refuses.'), ['line 1: add `--apply']);
  assert.deepStrictEqual(unclosed('a dry run (it only reads\nrefuses.'), ['line 1: a dry run (it only reads'], 'a parenthesis left open');
  assert.deepStrictEqual(unclosed('a dry run (it only reads `(`) refuses.'), [], 'a parenthesis inside a code span is not counted');
});
