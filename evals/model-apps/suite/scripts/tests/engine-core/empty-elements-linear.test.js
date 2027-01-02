'use strict'; // @test area=engine-core layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start

// Before a trimmed publish leaves, the barrier (host/publication-barrier.js screenPublish) and the gate's trim
// (engine/gates/publish-trim.js publishesSomething) ask whether anything is left in it once its empty elements are gone.
// They answered by replacing EMPTY_ELEMENT with '' until the text stopped changing: one pass a level of nesting, so the
// deepest ParameterXml within the publish budget (some 37,000 levels) took over eleven seconds in each. Both now read it
// with one scan (engine/gates/publication-answers.js withoutEmptyElements), which must answer the same text for every
// input — the passes' order matters on malformed markup (`<a /><b/></a>` keeps `</a>`; removing `<b/>` first would not).
//
// The answer must not change: fixtures/empty-elements.base.js is a FROZEN ORACLE — do not edit. It is the fixpoint as it
// was, byte for byte; its SHA-256 is pinned below, so any edit to it fails. The scan and it must answer alike for every
// ParameterXml in the committed route recordings (as sent and with its tables cut), for every text of up to six
// characters over the markup's own alphabet, and for generated nested and malformed markup.
//
// The work is counted, not timed: the scan reports the code units it reads, and no regular expression reads the text.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withoutEmptyElements } = require('../../../../../../plugins/model-apps/engine/gates/publication-answers.js');
const P = require('../../../../../../plugins/model-apps/engine/gates/publish-request.js');
const { recordingsDir, recordingsSkip } = require('../helpers/recordings-dir.js');

const BASE_FILE = path.join(SORTED_TESTS_DIR, 'fixtures', 'empty-elements.base.js');
const BASE_SHA256 = '54c69e89a628f0fdabba3fc8d25c7db7f553bea2c2e118743f9ce2bba2014d6a';
const OLD = require(BASE_FILE);
const doc = (inner) => `<importexportxml>${inner}</importexportxml>`;

// The work of one scan, observed: a scan that reports none (no count, zero) fails here rather than passing a bound.
function workOf(xml) {
  const work = { steps: 0 };
  const seen = [];
  const exec = RegExp.prototype.exec;
  RegExp.prototype.exec = function (s) { seen.push(this.source); return exec.call(this, s); };
  let out;
  try { out = withoutEmptyElements(xml, work); } finally { RegExp.prototype.exec = exec; }
  assert.equal(seen.length, 0, `no regular expression reads the text (read by /${seen[0]}/)`);
  assert.ok(Number.isInteger(work.steps) && work.steps > 0, `the scan counted its reading (got ${work.steps})`);
  return { out, steps: work.steps };
}

test('the frozen fixpoint is the one pinned', () => {
  const sha = crypto.createHash('sha256').update(fs.readFileSync(BASE_FILE, 'utf8').replace(/\r\n/g, '\n'), 'utf8').digest('hex');
  assert.equal(sha, BASE_SHA256);
});

test('the scan answers as the fixpoint for every short text over the markup\'s alphabet and for generated nested and malformed markup', () => {
  let texts = 0;
  const same = (xml, label = JSON.stringify(xml)) => {
    texts += 1;
    assert.equal(withoutEmptyElements(xml), OLD.withoutEmptyElements(xml), label);
  };
  const alphabet = ['<', '>', '/', 'a', 'b', ' '];
  const every = (s, left) => { same(s); if (left) for (const c of alphabet) every(s + c, left - 1); };
  every('', 6);
  // Every sequence of up to four pieces, so that a removal can join any two of them: `<a><<b/>/a>` is `<a></a>` next pass.
  const pieces = ['<a>', '</a>', '<', '/', 'a>', '/a>', '<b/>', ' ', '<a', '>', '</', '<a />'];
  const joined = (s, left) => { same(s); if (left) for (const t of pieces) joined(s + t, left - 1); };
  joined('', 4);
  // Seeded, so every run reads the same texts: tags in every spelling the expression reads, broken ones, and text.
  const tokens = ['<a>', '</a>', '<b>', '</b>', '<a/>', '<a />', '<b x="1">', '<a x/>', '<a', '<b', ' ', '\n', '\u00a0', '\ufeff', '/>', '>', '<', '</',
    'a', 'b', 'x', '/', 'a>', '/a>', '<a.b-c>', '</a.b-c>', '<_1/>', '<1>', '</a >', '< a/>', '<a x />', '\t', '</a', '</b', '<a\t/>', '<A>', '</A>', '<entities>', '</entities>'];
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
  for (let i = 0; i < 40000; i += 1) {
    let s = '';
    for (let j = 1 + Math.floor(next() * 30); j > 0; j -= 1) s += tokens[Math.floor(next() * tokens.length)];
    same(s);
  }
  const ws = ['', ' ', '\r\n\t', '\u2028\u3000'];
  for (const w of ws) {
    for (const depth of [1, 2, 3, 50, 500]) {
      const open = (i) => `<n${i % 3}${i % 2 ? ` k="${i}"` : ''}>${w}`;
      const close = (i) => `${w}</n${i % 3}>`;
      const nest = (inner, broken = -1) => Array.from({ length: depth }, (_, i) => open(i)).join('') + inner
        + Array.from({ length: depth }, (_, i) => (depth - 1 - i === broken ? `</m>${w}` : close(depth - 1 - i))).join('');
      for (const inner of ['', '<x/>', `<x a="1"${w}/>`, 'text', '<x>', '</x>', '<x', '<y/><z></z>', '<a /><b/></a>']) {
        same(nest(inner), `depth ${depth} around ${JSON.stringify(inner)} with ${JSON.stringify(w)}`);
        same(nest(inner, Math.floor(depth / 2)), `depth ${depth} around ${JSON.stringify(inner)}, one close mismatched`);
        same(doc(`<entities>${nest(inner)}</entities><nodes/>${w}`), `in a ParameterXml: depth ${depth} around ${JSON.stringify(inner)}`);
      }
    }
  }
  // Text joined across a removal completes a tag, a close tag or a name; a self-closing tag gives way to its own close.
  for (const k of [1, 2, 3, 40]) {
    for (const x of ['<a'.repeat(k) + '<z/>' + '>'.repeat(k), '<a x'.repeat(k) + '<z/>' + ' />'.repeat(k), `<a>${'</<z/>'.repeat(k)}a>`, `<ab${'<z/>c'.repeat(k)}>`,
      '<a /><b/></a>'.repeat(k), `${'<a>'.repeat(k)}<a /></a>${'</a>'.repeat(k)}`, `<<a/>${'b/>'.repeat(k)}`, `<a>${' '.repeat(k)}<b>${'<c/>'.repeat(k)}</b></c>`,
      `<a>${'<'.repeat(k)}${'<b/>/'.repeat(k)}a>`, `<a> <<b/>/<c/>a>`.repeat(k), `${'<a><'.repeat(k)}<b/>${'/a>'.repeat(k)}`]) same(x);
  }
  same(`<a>${' '.repeat(65536)}</a>`, 'a 64 KB run inside an element');
  same(`<a ${' '.repeat(65536)}/>`, 'a 64 KB run inside a tag');
  assert.ok(texts >= 110000, `the corpus is read whole (${texts})`);
});

test('the scan answers as the fixpoint for every recorded ParameterXml, as sent and with its tables cut', { skip: recordingsSkip('route-oracle') }, () => {
  const corpus = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) {
        for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
          if (!line.includes('"ev":"send"') || !line.includes('ParameterXml')) continue;
          const r = JSON.parse(line);
          if (r.body && typeof r.body.text === 'string') corpus.push([`${e.name}#${r.op}#${r.call}`, JSON.parse(r.body.text).ParameterXml]);
        }
      }
    }
  };
  walk(recordingsDir('route-oracle'));
  assert.ok(corpus.length >= 60, `the recordings hold the publishes the routes send (found ${corpus.length})`);
  let emptied = 0;
  for (const [name, xml] of corpus) {
    // What reaches the line: the ParameterXml with some of its tables and dashboards cut, then its emptied lists.
    const cuts = [xml, xml.replace(/<entity>[^<]*<\/entity>/gi, ''), xml.replace(/<entity>[^<]*<\/entity>/i, ''), xml.replace(/<dashboard>[^<]*<\/dashboard>/gi, '')];
    for (const cut of cuts) {
      for (const x of [cut, cut.replace(/<entities>\s*<\/entities>/gi, '').replace(/<dashboards>\s*<\/dashboards>/gi, '')]) {
        const was = OLD.withoutEmptyElements(x);
        assert.equal(withoutEmptyElements(x), was, name);
        if (!was.trim()) emptied += 1;
      }
    }
  }
  assert.ok(emptied > 0, 'the recordings hold publishes that a cut empties');
});

test('the barrier and the gate\'s trim read a cut publish\'s emptiness with the scan, at the deepest the budget allows', () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { applyTrim } = require('../../../../../../plugins/model-apps/engine/gates/publish-trim.js');
  const S = require('../helpers/request-scope-scenarios.js');
  const levels = Math.floor((P.PUBLISH_TEXT_BUDGET - JSON.stringify({ ParameterXml: doc('<entities><entity>account</entity></entities><y>z</y>') }).length) / 7);
  const deep = '<a>'.repeat(levels) + '</a>'.repeat(levels);
  // A scan that is not linear would take minutes over the deepest input: refuse it here on small ones first.
  const nested = (k) => workOf('<a>'.repeat(k) + '</a>'.repeat(k)).steps;
  assert.ok(nested(2000) <= 2 * nested(1000) + 64, 'the scan is linear in the levels');
  const publish = (inner) => ({ method: 'POST', url: `${S.API}/PublishXml`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ParameterXml: doc(`<entities><entity>account</entity></entities>${inner}`) }) });
  const answers = [];
  const exec = RegExp.prototype.exec;
  let fixpoint = 0;
  // The fixpoint's expression read the text a pass a level: stop at its first pass rather than wait out the rest.
  RegExp.prototype.exec = function (s) {
    if (this.source === OLD.EMPTY_ELEMENT.source) { fixpoint += 1; throw new Error('the empty-element fixpoint read the text'); }
    return exec.call(this, s);
  };
  try {
    for (const inner of [deep, `${deep}<y>z</y>`]) {
      assert.ok(P.withinBudget(publish(inner).body), 'within the budget');
      const barrier = createPublicationBarrier();
      barrier.hold('h', [{ type: 'table', table: 'account' }], [], 'held');
      const screened = barrier.publishScreen().screen(publish(inner));
      const trimmed = applyTrim(Object.freeze({ ...publish(inner), headers: Object.freeze({}) }), { tables: new Set(['account']), dashboards: new Set() });
      answers.push([Boolean(screened.answer), trimmed === null]);
    }
  } finally { RegExp.prototype.exec = exec; }
  assert.equal(fixpoint, 0, 'no pass a level');
  // Nothing but empty levels left: withheld whole, and no trim; a level holding text: sent trimmed, and trimmed alike.
  assert.deepEqual(answers, [[true, true], [false, false]]);
});

test('the scan reads each code unit a bounded number of times, however deep the markup', () => {
  const families = {
    'nested elements': (k) => '<a>'.repeat(k) + '</a>'.repeat(k),
    'nested elements with attributes and white space': (k) => '<a x="1"> '.repeat(k) + ' </a>'.repeat(k),
    'tags completed one a pass': (k) => '<a x'.repeat(k) + '<z/>' + ' />'.repeat(k),
    'a run walked again as each level goes': (k) => `<a>${' '.repeat(k)}${'<b>'.repeat(k)}${'</b>'.repeat(k)}</c>`,
    'siblings in every level': (k) => `<r>${'<a><b/>'.repeat(k)}${'</a>'.repeat(k)}</r>`,
    'a close tag joined one level a pass': (k) => `${'<a><'.repeat(k)}<b/>${'/a>'.repeat(k)}`,
  };
  for (const [name, make] of Object.entries(families)) {
    const small = workOf(make(1000)).steps;
    // Twice the levels must cost about twice the reading (a pass a level costs four times as much).
    assert.ok(workOf(make(2000)).steps <= 2 * small + 64, `${name}: the reading grows with the text, not its square`);
  }
  // At the publish budget: the deepest ParameterXml a body within it holds, read at most twice a code unit.
  const levels = Math.floor((P.PUBLISH_TEXT_BUDGET - JSON.stringify({ ParameterXml: doc('') }).length) / 7);
  const xml = doc('<a>'.repeat(levels) + '</a>'.repeat(levels));
  assert.ok(P.withinBudget(JSON.stringify({ ParameterXml: xml })), 'within the budget');
  const { out, steps } = workOf(xml);
  assert.equal(out, '', `${levels} empty levels leave nothing`);
  assert.ok(steps <= 2 * xml.length, `${levels} levels cost ${steps} reads of ${xml.length} code units: at most two each`);
});

// The reads above do not see what assembling the answer costs: a scan that copied the answer's prefix each time it grew would read
// as few code units and take time with the square of a fragmented answer. So the copying methods are observed while it runs: each
// string or list one makes is charged its length, and a string read other than the input its own length too (a prefix copied or
// flattened as it grows). The answer must be one of the strings made — its assembly was seen — so an uncounted assembly fails here.
function assemblyOf(xml) {
  const kinds = [[String.prototype, ['slice', 'substring', 'substr', 'split', 'concat', 'repeat', 'padStart', 'padEnd', 'trim', 'trimStart', 'trimEnd',
    'replace', 'replaceAll', 'normalize', 'charAt', 'at', 'indexOf']], [Array.prototype, ['join', 'concat', 'slice', 'flat']]];
  const saved = kinds.map(([proto, names]) => names.map((k) => [proto, k, proto[k]]));
  let units = 0;
  const made = [];
  for (const [proto, k, fn] of saved.flat()) {
    proto[k] = function (...a) {
      const r = fn.apply(this, a);
      if (typeof this === 'string' ? this !== xml : Array.isArray(this)) units += this.length;
      if (typeof r === 'string' || Array.isArray(r)) units += r.length;
      if (typeof r === 'string') made.push(r);
      return r;
    };
  }
  let out;
  try { out = withoutEmptyElements(xml); } finally { for (const [proto, k, fn] of saved.flat()) proto[k] = fn; }
  assert.ok(out === '' || made.includes(out), 'the answer was assembled where it is observed');
  assert.ok(Number.isInteger(units) && units >= out.length, `the assembly was charged (got ${units} for ${out.length} code units)`);
  return units;
}

test('the scan assembles what is left in work that grows with it, however fragmented', () => {
  const families = {
    'a survivor between every removal': (k) => 'x<a/>'.repeat(k),
    'survivors between emptied elements': (k) => 'xy<a> </a>'.repeat(k),
    'survivors inside kept elements': (k) => '<a>x<b/></a>'.repeat(k),
  };
  for (const [name, make] of Object.entries(families)) {
    const small = assemblyOf(make(1024));
    assert.ok(assemblyOf(make(2048)) <= 2 * small + 64, `${name}: assembling the answer grows with it, not its square`);
  }
});
