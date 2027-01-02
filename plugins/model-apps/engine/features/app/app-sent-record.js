'use strict';
// What the create of a new app sent, kept in the workspace beside the app's record from just before its publish goes out until that publish is confirmed.
//
// A run whose publish took effect with its answer lost leaves a live app, and the next run finishes it unasked only while nothing of it was changed (./unfinished-app.js). What was sent
// cannot be worked out afterwards: a create adds every active Main form, view and chart its tables have at that moment, and Dataverse keeps no time a form was made. So it is noted as it is sent.
//
// The record is written before the publish, never after: an app can only be live once it is there. A run stopped in the middle of the create leaves none, and none, like one that does not
// read as below, means the app is not compared and the build asks. It holds ids, component types and setting values only:
//   { "version": 1, "app": "<id>", "components": [["<id>", 60], ...], "roles": ["<id>", ...], "settings": [["<setting definition id>", "2"], ...] }

const { AUTHORIZED_VIEW } = require('../../transport/write-outcome.js');
const APP_SENT_RECORD = Symbol.for('power-platform-skills.model-apps.app-sent-record'); // transport/sensitive-configuration.js holdAppRecords `sent`

const VERSION = 1;
const DUPLICATE = '0x80040237';
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history'); // transport/http-client.js
// The types of the components a create names by '@odata.type'; a table is named as `contoso_projects(<id>)`.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodulecomponent
const COMPONENT = { systemform: 60, savedquery: 26, savedqueryvisualization: 59, sitemap: 62 };
const GUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const IS_GUID = new RegExp(`^${GUID}$`);
// What the SDK is told of a removal that was not sent, as the refusal it reports an app as kept for.
const notRemoved = async () => ({ status: 403, headers: {}, body: { error: { code: '0x80040220', message: 'not sent: an app this build made is not removed once it may be live' } } });
// The id a reference ends in: `contoso_projects(<id>)`, `https://contoso.crm.dynamics.com/api/data/v9.0/roles(<id>)`, or the bare id.
const idIn = (value) => ((new RegExp(`(${GUID})\\)?$`, 'i').exec(String(value)) || [])[1] || '').toLowerCase();

/**
 * `view`, noting what a push of app `id` through it sends, and writing the record when that push sends the app's publish. It sends nothing itself and changes no request. A view with no
 * session of its own (a test double) is answered as it is. A record that cannot be written does not stop the build: the next run then asks.
 *
 * One thing it does hold back. A create that fails removes the app it made, by a `delete` or in a change set (`postRaw`). Once its publish has gone out the app may be live, whole or in
 * part, so neither is sent, unless the service refused that first publish outright. A SQL deadlock is no such refusal: it rolls one statement back, and a publish does several things.
 * What a later try is answered says nothing of the first one, so the doubt stays, whether or not there is a record to write.
 */
function notingSent(view, id) {
  const record = view[APP_SENT_RECORD];
  if (typeof view[AUTHORIZED_VIEW] !== 'function') return view;
  const [components, roles, settings] = [new Map(), new Set(), new Map()];
  let definition = ''; // the setting the push looks up before it writes it
  let mayBeLive = false;
  const removal = (verb) => (transport, ...args) => (mayBeLive ? notRemoved() : transport[verb](...args));
  const calls = {
    // A setting that is there already, from a run stopped before its publish, is not sent again when it holds the value: as that create left it, it counts as sent.
    async get(transport, url, ...rest) {
      const answer = await transport.get(url, ...rest);
      const [, asked] = /\/appsettings\b.*_settingdefinitionid_value eq ([0-9a-f-]{36})/i.exec(decodeURIComponent(url)) || [];
      if (asked) definition = asked.toLowerCase();
      const row = asked && answer && answer.body && Array.isArray(answer.body.value) && answer.body.value[0];
      if (row) settings.set(definition, String(row.value));
      return answer;
    },
    async post(transport, url, body, ...rest) {
      const path = String(url).split('?')[0];
      if (/\/PublishXml$/.test(path)) {
        const text = JSON.stringify({ version: VERSION, app: String(id).toLowerCase(), components: [...components], roles: [...roles], settings: [...settings] });
        try { await record('write', id, text); } catch { /* no record (there may be no writer): the next run asks */ }
        const doubted = mayBeLive;
        mayBeLive = true;
        const answer = await transport.post(url, body, ...rest);
        // Any other 4xx is the service's own refusal, given before it ran; a 408 or a 429 can follow work already begun (live-verified: an app was live after a 429), and one the client got after a deadlock says nothing of that send.
        const afterDeadlock = [answer, answer.body].some((held) => held && held[HTTP_SEND_HISTORY] && held[HTTP_SEND_HISTORY].earlierDeadlock === true);
        if (!doubted && !afterDeadlock && answer.status >= 400 && answer.status < 500 && answer.status !== 408 && answer.status !== 429) mayBeLive = false;
        return answer;
      }
      if (/\/AddAppComponents$/.test(path)) for (const component of body.Components) components.set(Object.values(component).map(idIn).find(Boolean), COMPONENT[String(component['@odata.type']).split('.').pop()] || 1);
      if (/\/appsettings$/.test(path)) settings.set(idIn(body['settingdefinitionid@odata.bind']), String(body.value));
      const role = /\/appmoduleroles_association\/\$ref$/.test(path) && idIn(body['@odata.id']);
      if (role) roles.add(role);
      const answer = await transport.post(url, body, ...rest);
      // The push goes on without a role the service refused, so the app never had it. One whose answer was lost stays noted.
      if (role && answer.status >= 400 && (require('../../transport/governed-answer.js').envelopeOf(answer.body) || {}).code !== DUPLICATE) roles.delete(role);
      return answer;
    },
    async patch(transport, url, body, ...rest) {
      if (/\/appsettings\(/.test(url)) settings.set(definition, String(body.value));
      return transport.patch(url, body, ...rest);
    },
    delete: removal('delete'),
    postRaw: removal('postRaw'),
  };
  return view[AUTHORIZED_VIEW]((transport) => new Proxy({}, {
    get: (_, key) => { const member = Reflect.get(transport, key, transport); return typeof member !== 'function' ? member : Object.hasOwn(calls, key) ? (...args) => calls[key](transport, ...args) : member.bind(transport); },
    has: (_, key) => key in transport,
  }));
}

/** The record of app `id`: `{ components: Map id -> type, roles: Set, settings: Map definition id -> value }`; null when there is none, or none that reads as this module writes it. */
async function sentRecord(view, id) {
  try {
    const kept = JSON.parse(await view[APP_SENT_RECORD]('read', id));
    const pairs = (list, value) => list.every((pair) => pair.length === 2 && IS_GUID.test(pair[0]) && value(pair[1]));
    const whole = kept.version === VERSION && kept.app === String(id).toLowerCase() && kept.components.some(([, type]) => type === COMPONENT.sitemap) && pairs(kept.components, Number.isInteger)
      && kept.roles.every((role) => IS_GUID.test(role)) && pairs(kept.settings, (value) => typeof value === 'string');
    return whole ? { components: new Map(kept.components), roles: new Set(kept.roles), settings: new Map(kept.settings) } : null;
  } catch { return null; }
}

/** Drops the record of app `id`, which is as any app the build made from now on. One left behind counts no more: it is read only while the workspace holds the app's create as not confirmed. */
async function forgetSent(view, id) {
  try { await view[APP_SENT_RECORD]('remove', id); } catch { /* it counts no more */ }
}

module.exports = { notingSent, sentRecord, forgetSent, notRemoved };
