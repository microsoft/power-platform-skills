'use strict'; // @test area=features layer=root kind=behaviour
// A rebuild by a user who reads another language than the build writes. The form XML such a user reads carries a tab's or section's caption in
// the user's own language alone where it has one (measured live, base language 1031, a user who reads 1033, on a section a maker had captioned in
// both: the read held `<label description="Details by maker" languagecode="1033" />` and nothing else), and the SDK answers that caption as the
// label. Compared with the spec's, it "differed", so every rebuild wrote the spec's text over a German caption it had never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const GERMAN = 1031;
const ENGLISH = 1033;
const FORM = 'Gerät Formular';
const spec = ({ section = 'Angaben', tab = 'Allgemein' } = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoGeraete', displayName: 'Contoso Geräte', publisherPrefix: 'contoso' },
  app: { name: 'Geräte', uniqueName: 'contoso_geraete' },
  entities: [{ schemaName: 'contoso_geraet', displayName: 'Gerät', pluralName: 'Geräte', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Bezeichnung' }, columns: [] }],
  forms: [{ entity: 'contoso_geraet', name: FORM, layout: 'explicit', tabs: [{ name: 'allg', label: tab, sections: [{ name: 'angaben', label: section, fields: ['contoso_name'] }] }] }],
  appShell: { areas: [{ label: 'Bestand', groups: [{ label: 'Bestand', subAreas: [{ entity: 'contoso_geraet', title: 'Geräte' }] }] }] },
});

// The captions of the tab and the section, e.g. { tab: { 1031: 'Allgemein' }, section: { 1031: 'Angaben', 1033: 'Details' } }.
const LABELS = { tab: /(<tab\b[^>]*\bname="allg"[^>]*>)<labels>(.*?)<\/labels>/, section: /(<section\b[^>]*\bname="angaben"[^>]*>)<labels>(.*?)<\/labels>/ };
const captionsIn = (xml) => Object.fromEntries(Object.entries(LABELS).map(([of, at]) => [of, Object.fromEntries([...at.exec(xml)[2].matchAll(/description="([^"]*)" languagecode="(\d+)"/g)].map((m) => [m[2], m[1]]))]));
const withCaptions = (xml, of, captions) => xml.replace(LABELS[of], (_, open) => `${open}<labels>${Object.entries(captions).map(([lcid, text]) => `<label description="${text}" languagecode="${lcid}" />`).join('')}</labels>`);

// The fake behind what `reader` (an LCID) is shown of a form, and a service that keeps the captions a write leaves out.
function organization(reader) {
  const org = createLifecycleOrg({ baseLanguage: GERMAN });
  const written = [];
  const stored = () => org.find('systemforms', (f) => f.name === FORM)[0];
  const request = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname + new URL(req.url).search);
    const isForm = /\/systemforms[(?]/.test(where);
    if (isForm && req.method === 'PATCH' && /formxml/.test(req.body || '')) {
      const body = JSON.parse(req.body);
      if (LABELS.section.test(body.formxml)) {
        written.push(captionsIn(body.formxml));
        const before = captionsIn(stored().formxml);
        for (const of of Object.keys(LABELS)) body.formxml = withCaptions(body.formxml, of, { ...before[of], ...captionsIn(body.formxml)[of] });
      }
      return org.request({ ...req, body: JSON.stringify(body) });
    }
    const res = await org.request(req);
    if (!isForm || req.method !== 'GET' || res.statusCode !== 200) return res;
    const body = JSON.parse(res.body);
    for (const row of Array.isArray(body.value) ? body.value : [body]) {
      if (typeof row.formxml !== 'string' || !LABELS.section.test(row.formxml)) continue;
      for (const [of, captions] of Object.entries(captionsIn(row.formxml))) if (captions[reader] !== undefined) row.formxml = withCaptions(row.formxml, of, { [reader]: captions[reader] });
    }
    return { ...res, body: JSON.stringify(body) };
  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('form-caption-reader-'));
  const build = async (wanted, options = {}) => {
    const at = written.length;
    const { result, warnings } = await harness.build(wanted, { languageCode: GERMAN, verify: false, ...options });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    return { written: written.slice(at), warnings: warnings.map(String).filter((w) => /caption/.test(w)) };
  };
  const maker = async (captions) => {
    const row = stored();
    let { formxml } = row;
    for (const [of, own] of Object.entries(captions)) formxml = withCaptions(formxml, of, own);
    const call = (method, where, body) => org.request({ url: `${org.API}${where}`, method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok((await call('PATCH', `/systemforms(${row.formid})`, { formxml })).statusCode < 300);
    assert.ok((await call('POST', '/PublishXml', { ParameterXml: '<importexportxml><entities><entity>contoso_geraet</entity></entities></importexportxml>' })).statusCode < 300);
  };
  return { build, maker, captions: () => captionsIn(stored().formxml) };
}

const MAKERS = { tab: { [GERMAN]: 'Allgemein (Maker)', [ENGLISH]: 'General by maker' }, section: { [GERMAN]: 'Angaben (Maker)', [ENGLISH]: 'Details by maker' } };

test('a rebuild with the same spec by a user who reads another language leaves the captions it was not shown, and says nothing', async () => {
  const env = organization(ENGLISH);
  await env.build(spec());
  await env.maker(MAKERS);
  const again = await env.build(spec(), { baselineSpec: spec() });
  assert.deepEqual(env.captions(), MAKERS);
  assert.deepEqual(again, { written: [], warnings: [] }, 'the form is not sent at all');
});

test('a caption the spec changed since the last build is written, unread as it is; the others are left', async () => {
  const env = organization(ENGLISH);
  await env.build(spec());
  await env.maker(MAKERS);
  const changed = await env.build(spec({ section: 'Kenndaten' }), { baselineSpec: spec() });
  assert.deepEqual(env.captions(), { tab: MAKERS.tab, section: { [GERMAN]: 'Kenndaten', [ENGLISH]: 'Details by maker' } });
  assert.deepEqual(changed.warnings, []);
});

test('with no record of the last build the captions are left, and the build names them and what to do', async () => {
  const env = organization(ENGLISH);
  await env.build(spec());
  await env.maker(MAKERS);
  const again = await env.build(spec({ section: 'Kenndaten' }));
  assert.deepEqual(env.captions(), MAKERS);
  assert.equal(again.warnings.length, 1, again.warnings.join('\n'));
  assert.match(again.warnings[0], /form Gerät Formular: the captions of tab 'allg' and section 'angaben' were left as they are: .*language 1031.*1033/);
});

test('a caption that is in the language of the build is held to the spec as before, whoever reads it', async () => {
  for (const reader of [GERMAN, ENGLISH]) {
    const env = organization(reader);
    await env.build(spec());
    await env.maker({ section: { [GERMAN]: 'Angaben (Maker)' } });
    await env.build(spec(), { baselineSpec: spec() });
    assert.deepEqual(env.captions().section, { [GERMAN]: 'Angaben' }, `read in ${reader}`);
  }
});

test('a container with no caption at all gets the one of the spec as before', async () => {
  const env = organization(ENGLISH);
  await env.build(spec());
  await env.maker({ section: {} });
  await env.build(spec());
  assert.deepEqual(env.captions().section, { [GERMAN]: 'Angaben' });
});