'use strict';
const { ORIGIN } = require('./managed-wire.js');
// A declared dashboard whose create an earlier release could not finish: the cases record-older-dashboard-attempts.js records with that release, and
// features/dashboard-older-attempts.test.js goes on with.
const KEY = 'ops';
// `more`: the same dashboard with one more tile of each kind.
const specOf = (more = false) => ({
  solution: { uniqueName: 'ContosoBoards', displayName: 'Contoso Boards', publisherPrefix: 'contoso' },
  app: { name: 'Boards', uniqueName: 'contoso_boards' },
  dashboards: [{ name: 'Ops', key: KEY, reconcile: 'declared', description: 'Daily', tiles: [{ key: 'map', type: 'iframe', url: 'https://contoso.example/map', name: 'Crew map' }, { key: 'page', type: 'webresource', webResource: 'contoso_/page.html', name: 'Page' }, ...(more ? [{ key: 'map-2', type: 'iframe', url: 'https://contoso.example/depot', name: 'Depot map' }, { key: 'page-2', type: 'webresource', webResource: 'contoso_/depot.html', name: 'Depot' }] : [])] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Boards', subAreas: [{ dashboard: 'Ops', title: 'Ops' }] }] }] },
});
const platformOf = (languages) => (languages === 3 ? { emptyContainerCaptions: true, createPublishesDashboardCaptions: true, captionsFor: () => ({ base: 1031, saved: 1033, published: 1033 }) } : { emptyContainerCaptions: true, createPublishesDashboardCaptions: true, ...(languages > 1 ? { secondLanguage: 3082, iframeCaptionsInBaseLanguageOnly: true } : {}) });
const languagesOf = (languages) => (languages === 3 ? [1031, 1033, 1041] : languages > 1 ? [1033, 3082] : [1033]);
// An organization whose base language is German, with English and Japanese installed: what an account that reads English left there, measured for both releases
// (the build writes German; captionsFor in helpers/managed-wire.js). `next`: that release stops the same way again.
const STOPPED = { 'an account that reads English, a German build': { languages: 3, own: 1031, interrupt: () => {} } };
// The same, deleted as that release tells the maker to, and built once more by it. The stopped run published a table after the stop, as a build with another saved change
// does (live: one PublishXml, which its attempt counts). `after`: the folder that next build leaves.
const DELETED = { 'the same, a table published after the stop, and the dashboard deleted': { languages: 3, own: 1031, interrupt: () => {}, publishes: 'contoso_ticket', gone: true } };
const isCreate = (e) => e.method === 'POST' && e.path === 'systemforms';
const refused = (wire) => { for (let i = 0; i < 40; i += 1) wire.script(isCreate, { statusCode: 429, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }, unapplied: true }); };
// The connection is gone from the create on, so the build can neither send it again nor look what came of it: the next build has to. `answer`: what the create
// itself is answered; without it, the service's own answer.
const cutAt = (wire, answer) => {
  let cut = false;
  const creating = (e) => { const is = isCreate(e); const was = cut; cut = cut || is; return is ? !!answer : was; };
  for (let i = 0; i < 200; i += 1) wire.script(creating, i === 0 && answer ? answer : { error: new Error('socket hang up'), unapplied: true });
};
// A create that was not answered is gone on with only under the approval the build asks for.
const adopt = { authorizedAdoption: new Set([`dashboard:${KEY}`]) };
const INTERRUPTS = {
  'the create was refused before it started': { interrupt: refused },
  'the create was answered and never read back': { interrupt: (wire) => cutAt(wire) },
  'the create was answered, and the dashboard is gone since': { interrupt: (wire) => cutAt(wire), gone: true },
  'the create was answered, the dashboard is gone since, and its local copy was discarded': { interrupt: (wire) => cutAt(wire), gone: true, discarded: true },
  'the create was lost on the way': { interrupt: (wire) => cutAt(wire, { error: new Error('socket hang up'), unapplied: true }), authorize: adopt },
  'the answer of the create was lost': { interrupt: (wire) => cutAt(wire, { error: new Error('socket hang up') }), authorize: adopt },
  'the connection was lost just before two more tiles were written, and the local copy was discarded': { more: true, discarded: true, interrupt: (wire, writeAt) => { let n = 0; for (let i = 0; i < 200; i += 1) wire.script(() => (i === 0 ? (n += 1) : n) >= writeAt, { error: new Error('socket hang up'), unapplied: true }); } },
};
const CASES = Object.fromEntries([1, 2].flatMap((languages) => Object.entries(INTERRUPTS).map(([name, c]) => [`${name}, ${languages === 1 ? 'one language' : 'two languages'}`, { languages, ...c }])));
// The content writes in a wire's log, and a fresh environment in which such writes were made.
const contentWrites = (log) => log.filter((c) => c.method !== 'GET' && /^(systemforms|PublishXml)/.test(c.path)).map(({ method, path, body }) => ({ method, path, body }));
async function replay(wire, writes) {
  for (const { method, path, body } of writes) {
    const res = await wire.request({ method, url: `${ORIGIN}/api/data/v9.2/${path}`, headers: {}, body: JSON.stringify(body) });
    if (res.statusCode >= 300) throw new Error(`${method} ${path}: ${res.statusCode}`);
  }
}
// The next build comes this much later: the SDK reads a local copy of some age again before it edits it.
const LATER_MS = 24 * 60 * 60 * 1000;
const requestLine = (c) => `${c.method} ${c.path}`;

module.exports = { KEY, CASES, STOPPED, DELETED, specOf, platformOf, languagesOf, contentWrites, replay, requestLine, LATER_MS };
