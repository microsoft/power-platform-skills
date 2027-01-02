'use strict';
// An app folder and a stateful stand-in for Dataverse in which another writer saves a row right before the build does, so that a refusal (HTTP 412) is the
// stand-in's own: what the tests of save conflicts share (build/save-conflict-*-real-bundle.test.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { createLifecycleHarness } = require('./lifecycle-harness.js');
const { makeTempDir } = require('./temp-dirs.js');

/** An environment and an app folder. `meet(which, change)` has another writer save right before the build's next conditional save of that kind
 * (or before a read, where `which` names one). */
function world() {
  const org = createLifecycleOrg({ baseLanguage: 1033, asMeasured: true });
  let [waiting, said, warned, watch, losing] = [null, [], [], null, null];
  const observer = { line: (kind, text) => { if (kind === 'warn') warned.push(String(text)); }, transport: (request) => async (sent) => {
    if (watch) await watch(`${sent.method} ${decodeURIComponent(sent.url)}`);
    const ifMatch = Object.keys(sent.headers || {}).some((name) => name.toLowerCase() === 'if-match');
    if (waiting && (ifMatch || sent.method === 'GET') && waiting.which.test(`${sent.method} ${sent.url}`)) {
      const { change, before } = waiting;
      waiting = null;
      if (before) before();
      await change(/\(([^)]+)\)/.exec(sent.url)[1].toLowerCase());
    }
    const answer = await request(sent);
    if (losing && ifMatch && losing.which.test(`${sent.method} ${sent.url}`)) {
      const { then } = losing;
      losing = null;
      assert.ok(answer.statusCode < 300, `the save was refused: ${answer.statusCode}`);
      if (then) await then();
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    }
    return answer;
  } };
  const harness = createLifecycleHarness(org, makeTempDir('save-conflict-'), { observer });
  const other = async (where, body) => assert.equal((await org.request({ method: 'PATCH', url: `${org.API}${where}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).statusCode, 204);
  const only = (set) => [...org.rowsOf(set).values()][0];
  const build = async (what, options = {}) => {
    try {
      [said, warned] = [[], []];
      const { result, warnings } = await harness.build(what, { verify: false, sampleData: false, ...options });
      said = warnings.filter((text) => /could not be saved/.test(text));
      return result.ok === false ? { code: 'refused', message: (result.errors || []).join(' ') } : null;
    } catch (error) { return error; }
  };
  const publish = async (table) => assert.equal((await org.request({ method: 'POST', url: `${org.API}/PublishXml`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` }) })).statusCode, 204);
  return {
    org, build, publish, dropped: () => said, warned: () => warned, folder: harness.workspaceDir, other, app: () => only('appmodules').data, map: () => only('sitemaps').data.sitemapxml,
    /** `fn(request)` is asked before every request, and waited for. */
    watch(fn) { watch = fn; },
    /** The next conditional save of that kind is carried out, and its answer is lost; `then` has somebody else save right after it. */
    lose(which, then) { losing = { which, then }; },
    meet(which, change, before) { waiting = { which, change, before }; },
    records: () => (fs.existsSync(path.join(harness.workspaceDir, 'save-conflicts')) ? fs.readdirSync(path.join(harness.workspaceDir, 'save-conflicts')) : []),
    touchApp: (description) => () => other(`/appmodules(${only('appmodules').id})`, { description }),
    saveMap: (edit = (xml) => xml) => (id) => other(`/sitemaps(${id})`, { sitemapxml: edit(org.rowsOf('sitemaps').get(id).data.sitemapxml) }),
  };
}
const keyOf = (stop) => /--authorize "overwrite:([^"]+)"/.exec(stop.message)[1];
const refused = (stop) => { assert.equal(stop && stop.code, 'version-conflict', stop && stop.stack); assert.match(stop.message, /^[\w-]+ failed: Run the same command again/); assert.doesNotMatch(stop.message, /Maker|Re-fetch|[0-9a-f]{8}-[0-9a-f]{4}-/); };

module.exports = { world, keyOf, refused };
