'use strict';
// The translation-label golden's runner (scripts/tests/build/translation-labels-golden.test.js): the cases of
// scripts/tests/helpers/translation-label-cases.js — plain data — run through a module's `readTranslationLabels`,
// `isTranslationExport` and `settleCaption`, and their answers made plain data (a Map as its entries, a function as a mark), so
// Node and a hosted realm (the hosting worker's globals only) can be compared with one golden. Plain ECMAScript: it requires
// nothing, and a client is made here from its description.
//
// `translationLabelPortVectors` runs the engine module (engine/verify/translation-labels.js) over the ports a host hands it: a url
// port answering from the cases' table of facts (`urlFacts`, made with Node's parser), the archive codec given and the UTF-8 decoder given
// (`utf8`: decodeFatal). `wrap` (optional) hands the ports through a caller's wrapper first: a test that counts each port read passes one.

function plain(value) {
  if (value instanceof Map) return { map: [...value].map(([k, v]) => [plain(k), plain(v)]) };
  if (Array.isArray(value)) return value.map(plain);
  if (value === undefined) return '<undefined>';
  if (typeof value === 'function') return '<function>';
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

const thrown = (t) => (t.error !== undefined ? new Error(t.error) : t.value);

function clientOf(spec, seen) {
  if (spec.kind === 'none') return undefined;
  if (spec.kind === 'value') return spec.value;
  if (spec.kind === 'throws') return { post: (...args) => { seen.push(plain(args)); throw thrown(spec.thrown); } };
  if (spec.kind === 'rejects') return { post: async (...args) => { seen.push(plain(args)); throw thrown(spec.thrown); } };
  return { post: async (...args) => { seen.push(plain(args)); return spec.answer; } };
}

async function translationLabelVectors(subject, cases) {
  const { readTranslationLabels, isTranslationExport, settleCaption } = subject;
  const reads = [];
  for (const c of cases.reads) {
    const seen = [];
    let read;
    try {
      read = await readTranslationLabels(clientOf(c.client, seen), c.solution);
    } catch (err) {
      read = { threw: String(err && err.message) };
    }
    const result = read && read.ok === true
      ? {
        ok: true,
        keys: Object.keys(read),
        languages: plain(read.languages),
        lookups: cases.probes.map(([entity, id]) => plain(read.lookup(entity, id))),
        settles: cases.settles.map((s) => plain(settleCaption(read, s))),
      }
      : plain(read);
    reads.push({ what: c.what, seen, result });
  }
  const urls = cases.urls.map(({ method, url }) => {
    let answer;
    try {
      answer = isTranslationExport(method, url);
    } catch (err) {
      answer = `threw ${String(err && err.message)}`;
    }
    return { method: plain(method), url: plain(url), answer };
  });
  return { reads, urls };
}

async function translationLabelPortVectors(engine, codec, cases, { utf8, wrap } = {}) {
  const has = (text) => Object.prototype.hasOwnProperty.call(cases.urlFacts, text);
  const url = { parse: (text, base) => (base === undefined && has(text) ? cases.urlFacts[text] : null) };
  const ports = { url, codec, utf8 };
  const made = engine.createTranslationLabels(wrap ? wrap(ports) : ports);
  return translationLabelVectors({ readTranslationLabels: made.readTranslationLabels, isTranslationExport: made.isTranslationExport, settleCaption: engine.settleCaption }, cases);
}

module.exports = { translationLabelVectors, translationLabelPortVectors };
