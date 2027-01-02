'use strict';
// A lifecycle organisation (fake-lifecycle-org.js) in which the name and the description of a view, a form and an app are one text PER LANGUAGE, as measured live
// (base language 1031; 1033 and 1041 installed):
//   - a plain read, a PATCH and `name eq '…'` go by the text in the language of the signed-in USER, or the base language's where that one has none;
//   - RetrieveLocLabels answers, and SetLocLabels replaces, the whole set of texts;
//   - the publish of a table carries the texts of its views, and the publish of an app its own. Those of a FORM written by SetLocLabels it carries only once the
//     form's row was written after them, whatever was written (live-verified with five columns).
// A create stores its text for the user's language and the base one.
const SETS = ['savedqueries', 'systemforms', 'appmodules'];
const TEXTS = ['name', 'description'];
const labelsOf = (texts) => Object.entries(texts).map(([lcid, text]) => ({ Label: text, LanguageCode: Number(lcid) }));
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/**
 * @param {object} org a lifecycle organisation
 * @param {{ base: number, user: number }} languages
 * @returns {object} the organisation with `request` answered by language, and: `user.language` (the signed-in user's, to change), `texts(set, id, attribute)` ->
 *   `{ saved, live }`, `maker(set, id, attribute, texts)` what somebody types and publishes in Power Apps, `saves(...)` what is only saved, `localized` the two requests by language as `{ method, name, id, attribute, labels?, headers }`
 */
function localizedOrg(org, { base, user }) {
  const account = { language: user };
  const state = new Map();
  const seen = new WeakMap();
  const localized = [];
  const inner = org.request;
  const rows = () => SETS.flatMap((set) => [...org.rowsOf(set).entries()].map(([id, row]) => ({ set, id, row })));
  const at = (set, id, attribute) => state.get(`${set}|${id}|${attribute}`);
  const own = (texts) => texts && (texts[account.language] !== undefined ? texts[account.language] : texts[base]);
  // The rows as this user reads them, before a request; and what a request wrote or published, after it.
  const show = () => {
    for (const { set, id, row } of rows()) for (const attribute of TEXTS) {
      const t = at(set, id, attribute);
      if (!t) continue;
      if (own(t.saved) !== undefined) row.data[attribute] = own(t.saved);
      if (row.published && own(t.live) !== undefined) row.published[attribute] = own(t.live);
    }
  };
  const take = () => {
    for (const { set, id, row } of rows()) {
      const published = row.published && seen.get(row) !== row.published;
      for (const attribute of TEXTS) {
        const value = row.data[attribute];
        let t = at(set, id, attribute);
        if (!t) {
          if (typeof value !== 'string' || !value) continue;
          t = { saved: { [base]: value, [account.language]: value }, live: null, held: false };
          state.set(`${set}|${id}|${attribute}`, t);
        } else if (typeof value === 'string' && value !== own(t.saved)) t.saved = { ...t.saved, [account.language]: value };
        if (published && !t.held) t.live = { ...t.saved };
      }
      if (row.published) seen.set(row, row.published);
    }
  };
  const request = async (req) => {
    const url = new URL(req.url);
    const where = decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v[\d.]+/, '');
    const read = /^\/RetrieveLocLabels\(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=(true|false)\)\?@e=\{'@odata\.id':'(\w+)\(([0-9a-f-]+)\)'\}&@a='(\w+)'$/.exec(where);
    if (read && req.method === 'GET') {
      const [, saved, set, id, attribute] = read;
      localized.push({ method: 'GET', name: 'RetrieveLocLabels', set, id, attribute, headers: req.headers });
      if (!org.rowsOf(set).has(id)) return json(404, { error: { code: '0x80040217', message: 'Does Not Exist' } });
      const t = at(set, id, attribute);
      return json(200, { Label: { LocalizedLabels: labelsOf((t && (saved === 'true' ? t.saved : t.live)) || {}), UserLocalizedLabel: null } });
    }
    if (where === '/SetLocLabels' && req.method === 'POST') {
      const body = JSON.parse(req.body);
      const [set, key] = { savedquery: ['savedqueries', 'savedqueryid'], systemform: ['systemforms', 'formid'], appmodule: ['appmodules', 'appmoduleid'] }[body.EntityMoniker['@odata.type'].split('.').pop()];
      const id = body.EntityMoniker[key];
      localized.push({ method: 'POST', name: 'SetLocLabels', set, id, attribute: body.AttributeName, labels: body.Labels, headers: req.headers });
      const t = at(set, id, body.AttributeName) || { live: null };
      state.set(`${set}|${id}|${body.AttributeName}`, { ...t, saved: Object.fromEntries(body.Labels.map((l) => [l.LanguageCode, l.Label])), held: set === 'systemforms' });
      return { statusCode: 204, headers: {}, body: '' };
    }
    show();
    const res = await inner(req);
    const form = /^\/systemforms\(([0-9a-f-]+)\)/.exec(where);
    if (form && req.method === 'PATCH' && res.statusCode < 300) for (const attribute of TEXTS) { const t = at('systemforms', form[1], attribute); if (t) t.held = false; }
    take();
    return res;
  };
  return {
    ...org, request, localized, user: account,
    texts: (set, id, attribute) => { const t = at(set, id, attribute); return t ? { saved: { ...t.saved }, live: t.live && { ...t.live } } : null; },
    // Typed and saved there, not published.
    saves: (set, id, attribute, texts) => { const t = at(set, id, attribute); state.set(`${set}|${id}|${attribute}`, { ...t, saved: { ...t.saved, ...texts } }); },
    // Typed and published in Power Apps.
    maker: (set, id, attribute, texts) => { const t = at(set, id, attribute) || { live: null, held: false }; const saved = { ...t.saved, ...texts }; state.set(`${set}|${id}|${attribute}`, { ...t, saved, live: { ...saved } }); },
  };
}

module.exports = { localizedOrg };
