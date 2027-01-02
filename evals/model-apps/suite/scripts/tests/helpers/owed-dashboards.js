'use strict';
const { ORIGIN, createManagedWire } = require('./managed-wire.js');
// A publish of a declared dashboard that release 2.31.1 left owed, in an organization of German and English: the debts record-owed-dashboards.js records with that
// release, and features/dashboard-older-attempts.test.js goes on with.
const GERMAN = 1031;
const ENGLISH = 1033;
const LANGUAGES = [GERMAN, ENGLISH];
const KEY = 'ops';
const specOf = (dashboard) => ({
  solution: { uniqueName: 'ContosoTafel', displayName: 'Contoso Tafel', publisherPrefix: 'contoso' },
  app: { name: 'Tafeln', uniqueName: 'contoso_tafel' },
  dashboards: [dashboard],
  appShell: { areas: [{ label: 'Arbeit', groups: [{ label: 'Tafeln', subAreas: [{ dashboard: 'Ops', title: 'Ops' }] }] }] },
});
const dashboardOf = (name) => ({ name: 'Ops', key: KEY, reconcile: 'declared', tiles: [{ key: 'map', type: 'iframe', url: 'https://contoso.example/map', name }] });
// 2.31.1 sends a new tile's caption in every installed language, here "Karte", and a later change of its name in the language of the build alone. `built`: that
// language. `hidden`: the other one's captions are not in that account's read of the published layer. `same`: the other language reads "Plan" already, in both
// layers. `drafted`: somebody then drafted the other language's caption, and that release was run once more: it proved the changed row again and kept the debt. `unpublished`: the dashboard has
// no published layer.
const DEBTS = {
  'an English name': { built: ENGLISH },
  'an English name, by an account not shown German': { built: ENGLISH, hidden: true },
  'a German name, English the same on both layers': { built: GERMAN, same: true },
  'an English name, a German draft proved again since': { built: ENGLISH, drafted: true },
  'an English name never published, a German draft proved again since': { built: ENGLISH, hidden: true, unpublished: true, drafted: true },
};
const otherOf = (lcid) => (lcid === GERMAN ? ENGLISH : GERMAN);
const captioned = (xml, lcid, text) => xml.replace(new RegExp(`description="[^"]*[^"]" languagecode="${lcid}"`), `description="${text}" languagecode="${lcid}"`);

// An environment with the rows given, as one account reads it: `hide`, the language whose captions its read of the published layer does not carry; the empty
// captions of a tab and a section are in the language it reads (`reader`). `refuseSaved`: how many reads of the saved row are refused first. `cutAfterMember`:
// the connection is gone once the dashboard's membership is written, which leaves only its publish.
function environment({ saved = [], published = [] } = {}) {
  const wire = createManagedWire({ platform: { emptyContainerCaptions: true, createPublishesDashboardCaptions: true } });
  for (const row of saved) wire.saved.set(row.formid, { ...row });
  for (const row of published) wire.published.set(row.formid, { ...row });
  const account = { hide: null, reader: ENGLISH, refuseSaved: 0, onSavedRead: null, get cutAfterMember() { return cutting; }, set cutAfterMember(on) { cutting = on; cut = null; } };
  let cutting = false;
  let cut = null;
  let savedReads = 0;
  const request = wire.request;
  wire.request = async (req) => {
    const where = decodeURIComponent(new URL(req.url).pathname);
    const form = req.method === 'GET' && /\/systemforms\(/.test(where);
    const unpublished = where.includes('RetrieveUnpublished');
    if (form && unpublished && account.refuseSaved > 0) { account.refuseSaved -= 1; return { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"Not now."}}' }; }
    if (form && unpublished && account.onSavedRead) account.onSavedRead(savedReads += 1);
    const res = await request(req);
    if (!form || res.statusCode !== 200) return res;
    const row = JSON.parse(res.body);
    if (typeof row.formxml !== 'string') return res;
    if (account.hide && !unpublished) row.formxml = row.formxml.replace(new RegExp(`<label description="[^"]+" languagecode="${account.hide}" />`, 'g'), '');
    row.formxml = row.formxml.replace(/<label description="" languagecode="\d+" \/>/g, `<label description="" languagecode="${account.reader}" />`);
    return { ...res, body: JSON.stringify(row) };
  };
  const gone = (e) => { if (account.cutAfterMember && !cut && e.path === 'AddSolutionComponent') { cut = e; return false; } return account.cutAfterMember && !!cut && e !== cut; };
  for (let i = 0; i < 300; i += 1) wire.script(gone, { error: new Error('socket hang up'), unapplied: true });
  return { wire, account };
}
const sentOf = (log) => log.filter((c) => c.method !== 'GET' && /^(systemforms|PublishXml)/.test(c.path)).map((c) => `${c.method} ${c.path.replace(/\(.*/, '')}`);

module.exports = { ORIGIN, GERMAN, ENGLISH, LANGUAGES, KEY, DEBTS, specOf, dashboardOf, otherOf, captioned, environment, sentOf };
