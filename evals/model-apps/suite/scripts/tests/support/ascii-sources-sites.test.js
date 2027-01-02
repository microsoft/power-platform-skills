'use strict'; // @test area=support layer=unit kind=guard
// The seven sites of the shipped sources that helpers/ascii-sources.js refuses (a regular expression literal reads its source
// text, a String.raw template its raw text), so they were written in ASCII by hand (plugins/model-apps/AGENTS.md, "ASCII-only
// sources"). Each is found once, and reads as the original did; the functions built on them answer as pinned.
// This file is ASCII: every non-ASCII character in it is written as an escape.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('../vendor/acorn.cjs');
const { REPO_ROOT } = require('../helpers/plugin-root.js');

const ELLIPSIS = '\u2026';
const DASH = '\u2014';
const GRIN = '\u{1f600}';

// The seven sites of the real tree written in ASCII by hand (the tool refuses every one): four regular expression literals in
// model-apps and one in pcf's copy, and two String.raw templates. Each is found in its file exactly once, and reads as the
// original did: a regular expression has the original's flags and the same matches on every probe; a String.raw template builds
// the original's string. ORIGINAL is each site as it was, built from escapes, so its .source is the original's.

// A test from the start of the probe: a /g pattern's lastIndex would otherwise carry over from one probe to the next.
const hit = (re, probe) => { re.lastIndex = 0; const yes = re.test(probe); re.lastIndex = 0; return yes; };

const SITES = [
  {
    file: 'plugins/model-apps/engine/contract/app-spec.js',
    original: new RegExp('[\u00df\u00e6\u0153\u00f8\u0142\u0111\u03c2]', 'g'),
    find: (re) => re.flags === 'g' && [...'\u00df\u00e6\u0153\u00f8\u0142\u0111\u03c2'].every((c) => hit(re, c)) && !hit(re, '\u00e9') && !hit(re, ' '),
  },
  {
    file: 'plugins/model-apps/engine/features/pages/genpage-plan-semantics.js',
    original: new RegExp('^(["\'\u201c\u2018])(.*)(["\'\u201d\u2019])$', 'u'),
    find: (re) => re.flags === 'u' && hit(re, '\u201cx\u201d') && hit(re, '\u2018x\u2019') && hit(re, '"x"'),
  },
  {
    file: 'plugins/model-apps/engine/features/pages/genpage-plan-semantics.js',
    original: /^(A[1-9][0-9]*)(?:[ \t]+[\u2014\u2013-][ \t]+(\S.*))?$/,
    find: (re) => { const m = re.exec('A1 \u2014 t'); return Boolean(m) && m[1] === 'A1' && m[2] === 't'; },
  },
  {
    file: 'plugins/model-apps/engine/features/pages/source-literals.js',
    original: new RegExp('^(\\.\\.\\.|\u2026)'),
    find: (re) => re.flags === '' && re.test('\u2026') && re.test('...') && !re.test(' ...'),
  },
  {
    file: 'plugins/pcf/scripts/lib/source-literals.js',
    original: new RegExp('^(\\.\\.\\.|\u2026)'),
    find: (re) => re.flags === '' && re.test('\u2026') && re.test('...') && !re.test(' ...'),
  },
  { file: 'plugins/model-apps/engine/features/pages/source-literals.js', raw: '^W*(\\.\\.\\.|\u2026)W*$' },
  { file: 'plugins/pcf/scripts/lib/source-literals.js', raw: '^W*(\\.\\.\\.|\u2026)W*$' },
];

const SITE_PROBES = [
  '', 'a', 's', '...', ELLIPSIS, `${ELLIPSIS} more`, '... more', ` ${ELLIPSIS}`, '"quoted"', "'quoted'", '\u201cquoted\u201d',
  '\u2018quoted\u2019', '\u201cmixed"', '"mixed\u201d', GRIN, 'A1', `A1 ${DASH} a note`, 'A12 \u2013 a note', 'A3 - a note',
  `A1 ${DASH}a`, 'A1 -- no', 'A0 - no', 'Stra\u00dfe', '\u00c6on \u0152uvre', '\u00d8st \u0141\u00f3d\u017a \u0110',
  '\u03c3\u03bf\u03c6\u03bf\u03c2', 'ss ae oe', '\\u2026', '\\u00df',
];
const matches = (re, probe) => {
  re.lastIndex = 0;
  const m = re.exec(probe);
  re.lastIndex = 0;
  return JSON.stringify([m && [...m], m && m.index, probe.replace(re, (...g) => `<${g.slice(0, -2).join('|')}>`)]);
};

function literalsOf(rel) {
  const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
  const ast = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true });
  const regexps = [];
  const rawTemplates = [];
  const walk = (node) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Literal' && node.regex) regexps.push({ node, raw: text.slice(node.start, node.end) });
    if (node.type === 'TaggedTemplateExpression' && text.slice(node.tag.start, node.tag.end) === 'String.raw' && node.quasi.quasis.some((q) => q.value.raw.includes('\\.\\.\\.|'))) {
      rawTemplates.push({ node, raw: text.slice(node.start, node.end) });
    }
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(ast);
  return { regexps, rawTemplates };
}

test('the seven hand-written sites are each found once and read as the original did', () => {
  for (const site of SITES) {
    const { regexps, rawTemplates } = literalsOf(site.file);
    if (site.raw) {
      assert.equal(rawTemplates.length, 1, `${site.file}: one String.raw ellipsis template`);
      const [t] = rawTemplates;
      assert.doesNotMatch(t.raw, /[^\x00-\x7f]/, `${site.file}: ${t.raw} is written in ASCII`);
      assert.equal(vm.runInNewContext(t.raw, { WS_SINGLE_LINE: 'W' }), site.raw, `${site.file}: the String.raw result`);
      const was = new RegExp(site.raw, 'm');
      const now = new RegExp(vm.runInNewContext(t.raw, { WS_SINGLE_LINE: 'W' }), 'm');
      for (const probe of SITE_PROBES.concat(['W...W', `W${ELLIPSIS}`, `a\n${ELLIPSIS}\nb`])) assert.equal(matches(now, probe), matches(was, probe));
      continue;
    }
    const found = regexps.filter(({ node }) => {
      try { return site.find(new RegExp(node.regex.pattern, node.regex.flags)); } catch { return false; }
    });
    assert.equal(found.length, 1, `${site.file}: ${site.original} is found once`);
    const [{ node, raw }] = found;
    const now = new RegExp(node.regex.pattern, node.regex.flags);
    assert.equal(now.flags, site.original.flags, `${site.file}: ${raw} keeps its flags`);
    assert.doesNotMatch(raw, /[^\x00-\x7f]/, `${site.file}: ${raw} is written in ASCII`);
    let hits = 0;
    for (const probe of SITE_PROBES) {
      assert.equal(matches(now, probe), matches(site.original, probe), `${site.file} ${raw} on ${JSON.stringify(probe)}`);
      if (hit(site.original, probe)) hits += 1;
    }
    assert.ok(hits > 1, `${site.file}: the probes reach ${raw}`);
  }
});

test('the functions over the hand-written sites answer as pinned: dashboardNameKey and findElisionMarker (model-apps and pcf)', () => {
  const { dashboardNameKey } = require(path.join(REPO_ROOT, 'plugins/model-apps/engine/contract/app-spec.js'));
  assert.deepEqual(
    ['Stra\u00dfe', '\u00c6on \u0152uvre', '\u00d8st \u0141\u00f3d\u017a \u0110', '\u03c3\u03bf\u03c6\u03bf\u03c2', 'plain'].map(dashboardNameKey),
    ['strasse', 'aeon oeuvre', 'ost lodz d', '\u03c3\u03bf\u03c6\u03bf\u03c3', 'plain'],
  );
  const bare = 'a bare `...` line standing in for code';
  const comment = 'a comment that elides code (`// ...`)';
  for (const rel of ['plugins/model-apps/engine/features/pages/source-literals.js', 'plugins/pcf/scripts/lib/source-literals.js']) {
    const { findElisionMarker } = require(path.join(REPO_ROOT, rel));
    assert.deepEqual(
      [`const a = 1;\n${ELLIPSIS}\nconst b = 2;`, 'const a = 1;\n...\n', `const a = 1; // ${ELLIPSIS} more\n`, 'const a = 1; // ... more\n', `const s = "${ELLIPSIS}";\n`, 'const a = 1;\n'].map((code) => findElisionMarker(code)),
      [bare, bare, comment, comment, null, null],
      rel,
    );
  }
});
