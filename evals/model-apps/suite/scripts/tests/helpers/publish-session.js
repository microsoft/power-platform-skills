'use strict';
// One SDK session over the plugin's own HTTP client and the shipped SDK, with a service that answers each PublishXml by what it publishes:
// for a test of how one publish is sent and read, with no build around it (publish-siblings.test.js, publish-retry-after-dates.test.js).
//   answers   { <table>: [answer, ...] }: the answers the publishes naming that table get, in turn (the last repeats); a table with none is
//             answered 204. An answer is a port answer, or a function making one (async allowed: a publish held until the test lets it go).
//   sent      the tables of each PublishXml handed to the socket, in order, e.g. ['contoso_task', 'contoso_project+contoso_task']
//   requests  every request handed to the socket, as { method, url, headers, body }
//   waits     each wait the client took, in ms; `credentials` each credential it asked for: 'plain', or 'fresh' after a 401
const { makeTempDir } = require('./temp-dirs.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = 'token-'.padEnd(48, 'x');
const GOVERNED = Symbol.for('power-platform-skills.model-apps.governed-publish');
const answer = (statusCode, code, message, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ error: { code, message } }) });
const DONE = () => ({ statusCode: 204, headers: {}, body: '' });
const UNAVAILABLE = () => answer(503, '0x80040216', 'An unexpected error occurred.');
const REFUSED = () => answer(401, '0x80072560', 'The access token is invalid.');
const PROTECTED = (retryAfter) => () => answer(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', retryAfter === undefined ? {} : { 'retry-after': retryAfter });
const publishXml = (...tables) => ({ ParameterXml: `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>` });

function publishSession({ answers = {}, now } = {}) {
  const sent = [];
  const requests = [];
  const waits = [];
  const credentials = [];
  const turn = {};
  const request = async (req) => {
    requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body: req.body });
    if (!/\/(?:Microsoft\.Dynamics\.CRM\.)?Publish(?:All)?Xml$/.test(req.url)) return { statusCode: 200, headers: {}, body: '{"value":[]}' };
    const xml = (JSON.parse(req.body || '{}') || {}).ParameterXml;
    const what = xml === undefined ? '(everything)' : [...String(xml).matchAll(/<entity>([^<]+)<\/entity>/g)].map((m) => m[1]).join('+');
    sent.push(what);
    const given = answers[what] || [DONE];
    turn[what] = (turn[what] || 0) + 1;
    const next = given[Math.min(turn[what], given.length) - 1];
    return typeof next === 'function' ? next() : next;
  };
  const client = createAzHttpClient(ORG, {
    getToken: (_url, options) => { credentials.push(options && options.fresh ? 'fresh' : 'plain'); return TOKEN; },
    request, sleep: async (ms) => { waits.push(ms); }, random: () => 0, ...(now ? { now } : {}),
  });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('publish-session-')), instanceUrl: ORG, httpClient: client });
  return {
    sdk, sent, requests, waits, credentials,
    // A publish no caller watches, as any direct request of the session: the answer it got.
    direct: (tables, options) => sdk.dataverse.post('/PublishXml', publishXml(...[].concat(tables)), options),
    // The same request as the build makes its own raw publishes; a release without a governed publish sends it as it is.
    governed: (tables, options) => { const send = () => sdk.dataverse.post('/PublishXml', publishXml(...[].concat(tables)), options); return typeof sdk[GOVERNED] === 'function' ? sdk[GOVERNED](send) : send(); },
  };
}

module.exports = { publishSession, publishXml, GOVERNED, ORG, DONE, UNAVAILABLE, REFUSED, PROTECTED };
