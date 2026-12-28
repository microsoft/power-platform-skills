'use strict';
// What a route-oracle child (helpers/route-oracle-recorder.js runEntry, record mode) is answered for ONE publish, in place of its
// scenario's organisation: the first PublishXml whose ParameterXml matches `xml` gets `answer`, and every other send - a second send of
// the same publish included - is the scenario's own. It sits where the fake SERVICE answers, below the whole composition, so the run's own
// client, transport and Node adapter send exactly as they would to Dataverse (as helpers/stock-root-answers-preload.js does, which matches
// a send by its place, not by what it publishes).
//
// A run gets a preload of its own, written beside it (`preloadFile`), that calls `install({ xml, answer })`: `xml` the source of a RegExp
// over the ParameterXml, e.g. `^<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>$`, and `answer`
// the recorder's `{ status, headers, body }`.
const fs = require('node:fs');
const path = require('node:path');

// `times` (default 1) is how many matching sends get `answer`; -1 answers every one (a refusal that persists). `skip` (default 0) matching
// sends are the scenario's own first: an earlier publish of the same scope is left alone.
function install({ xml, answer, times = 1, skip = 0 }) {
  const config = global.__modelAppsRouteOracleConfig;
  if (!config || config.mode !== 'record') throw new Error('publish-answer-preload: load it after the route-oracle recorder of a recorded run');
  const scenario = require(config.scenarioModule).scenarios[config.scenario];
  const own = scenario.answer;
  const target = new RegExp(xml);
  let met = 0;
  scenario.answer = (req, shared) => {
    const publish = req.method === 'POST' && /\/PublishXml$/.test(req.path) && req.json && typeof req.json.ParameterXml === 'string';
    if (publish && target.test(req.json.ParameterXml) && (skip-- <= 0) && (times < 0 || met < times)) {
      met += 1;
      return answer;
    }
    return own(req, shared);
  };
}

// A preload in `dir` that installs `rule`: the recorder's child is handed preloads by path, and inherits no variable of the test's.
function preloadFile(dir, rule) {
  const file = path.join(dir, `publish-answer-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(file, `require(${JSON.stringify(__filename)}).install(${JSON.stringify(rule)});\n`);
  return file;
}

module.exports = { install, preloadFile };
