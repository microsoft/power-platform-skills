'use strict';
// Counts, in a real command-line process, how many times the App Spec contract builds a table's choice index while it VALIDATES a
// spec: each choice-value map (choiceValueMap) and each MultiChoice column set (`new Set((entity.columns || []).filter(`), the two
// structures sample-data validation needs per table. The contract's two files are rewritten as they load, at those construction sites only,
// so no validator, port or other code of the command is replaced. A construction is counted only while a validator's frame is on the
// stack, so the plan's own later phases (which resolve the rows again, as the loader does) are not counted.
//
// The counts are written, as JSON, to SAMPLE_INDEX_COUNT_OUT when the process exits: { map, set } — or { error } when a construction
// site this helper rewrites is not in the source exactly as many times as it expects, so a moved or renamed site fails the test that
// reads the file instead of silently counting nothing.
const fs = require('node:fs');
const Module = require('node:module');

const OUT = process.env.SAMPLE_INDEX_COUNT_OUT;
const TARGET = /[\\/]engine[\\/]contract[\\/](app-spec|schema-feature-contract)\.js$/;
// The validators' frames: the general one, and the contract's internal variants of it.
const IN_VALIDATION = /\bat (?:\S+\.)?(?:validateAppSpec|validateSpecWith|validateStockBuildCliPlanCopyInternal) /;
const SET = 'new Set((entity.columns || []).filter(';
const SITES = {
  'app-spec': [{ kind: 'map', from: 'function choiceValueMap(entity, spec) {', times: 1 }, { kind: 'set', from: SET, times: 1 }],
  'schema-feature-contract': [{ kind: 'set', from: SET, times: 1 }],
};

const counts = { map: 0, set: 0 };
let error = null;
globalThis.__sampleIndexBuilt = (kind) => {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 200;
  const stack = new Error().stack;
  Error.stackTraceLimit = limit;
  if (IN_VALIDATION.test(stack)) counts[kind] += 1;
};

function rewrite(source, file) {
  let out = source;
  for (const { kind, from, times } of SITES[file]) {
    const found = out.split(from).length - 1;
    if (found !== times) {
      error = `expected ${times} of ${JSON.stringify(from)} in ${file}.js, found ${found}`;
      return source;
    }
    const to = kind === 'map' ? `${from} globalThis.__sampleIndexBuilt('map');` : "new Set((globalThis.__sampleIndexBuilt('set'), entity.columns || []).filter(";
    out = out.split(from).join(to);
  }
  return out;
}

const compile = Module.prototype._compile;
Module.prototype._compile = function compileCounted(content, filename) {
  const target = TARGET.exec(filename);
  return compile.call(this, target ? rewrite(content, target[1]) : content, filename);
};

process.on('exit', () => {
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(error ? { error } : counts));
});
