'use strict'; // @test area=support layer=recorded kind=golden
// One verdict per URL, whatever conformant parser the host has. engine/tests/fixtures/url-verdicts.corpus.json records the App Spec
// contract's verdict on every absolute input of the facts corpus (engine/support/url-facts.corpus.json); each answer the facts
// corpus licenses for an input — the one recorded answer, or each of an unsettled input's — must give that verdict, through the
// engine's URL service adapter exactly as a host's parse reaches the contract. Policy: WHATWG semantics are normative, and where
// conformant parsers disagree (an xn-- label that does not decode) the engine refuses the URL itself. The limit: a label that decodes
// but that strict IDNA processing rejects (an unsettled case marked `verdict: 'host'`) is not the engine's to decide without its own
// IDNA tables, so its verdict follows the host's parse, and the verdict corpus does not list it.

const test = require('node:test');
const assert = require('node:assert/strict');
const FACTS = require('../../../../../plugins/model-apps/engine/support/url-facts.corpus.json');
const VERDICTS = require('./fixtures/url-verdicts.corpus.json');
const { isSafeHttpUrl } = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { statableBinding } = require('../../../../../plugins/model-apps/engine/contract/page-bindings.js');
const { contractParse } = require('../../../../../plugins/model-apps/engine/ports/url.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { aceLabelsDecode } = require('../../../../../plugins/model-apps/engine/contract/punycode-label.js');

function judge(input, answer) {
  const parse = contractParse({ parse: () => answer });
  return { httpUrl: isSafeHttpUrl(input, parse), dataset: statableBinding('connectorBindings', { dataset: input }, parse).leftOut.length === 0 };
}

const licensed = new Map();
for (const c of FACTS.cases) if (c.base === undefined) licensed.set(c.input, [c.facts]);
const settled = FACTS.unsettled.filter((c) => c.verdict === undefined);
const hostDecided = FACTS.unsettled.filter((c) => c.verdict !== undefined);
for (const c of settled) licensed.set(c.input, c.answers);

test('the verdict corpus lists every absolute input of the facts corpus once, with one verdict each', () => {
  const inputs = VERDICTS.verdicts.map((v) => v.input);
  assert.equal(new Set(inputs).size, inputs.length, 'no input is listed twice');
  assert.deepEqual([...inputs].sort(), [...licensed.keys()].sort());
  for (const v of VERDICTS.verdicts) assert.deepEqual(Object.keys(v).sort(), ['dataset', 'httpUrl', 'input'], v.input);
});

test('every licensed answer gives the recorded verdict, and so does this host\'s parser', () => {
  for (const v of VERDICTS.verdicts) {
    const expected = { httpUrl: v.httpUrl, dataset: v.dataset };
    for (const answer of licensed.get(v.input)) assert.deepEqual(judge(v.input, answer), expected, `${JSON.stringify(v.input)} answered ${JSON.stringify(answer && answer.href)}`);
    assert.deepEqual(judge(v.input, nodeUrlFacts(v.input)), expected, `${JSON.stringify(v.input)} on this host`);
  }
});

test('an unsettled input is refused by both judges, whichever answer the host gives', () => {
  assert.ok(settled.length >= 2);
  for (const c of settled) {
    assert.ok(c.answers.length >= 2, c.input);
    for (const answer of c.answers) assert.deepEqual(judge(c.input, answer), { httpUrl: false, dataset: false }, `${c.input} answered ${JSON.stringify(answer && answer.href)}`);
  }
});

test('a decodable label that strict IDNA may reject is the host\'s verdict: left out of the verdict corpus, each answer judged as given', () => {
  assert.ok(hostDecided.length >= 1);
  const listed = new Set(VERDICTS.verdicts.map((v) => v.input));
  for (const c of hostDecided) {
    assert.equal(c.verdict, 'host', c.input);
    assert.ok(!listed.has(c.input), `${c.input} is not the engine's to give one verdict`);
    const kept = c.answers.filter((a) => a !== null);
    assert.ok(c.answers.includes(null) && kept.length === 1, `${c.input}: one host refuses it, another keeps it`);
    // The class: every label decodes, so the engine's own check passes it and the host's parser decides.
    assert.equal(aceLabelsDecode(kept[0].hostname), true, c.input);
    assert.deepEqual(judge(c.input, null), { httpUrl: false, dataset: false }, `${c.input} refused by the host`);
    assert.deepEqual(judge(c.input, kept[0]), { httpUrl: true, dataset: true }, `${c.input} kept by the host`);
  }
});