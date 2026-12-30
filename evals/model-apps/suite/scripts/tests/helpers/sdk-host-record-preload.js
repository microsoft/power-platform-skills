'use strict';
// A `--require` preload for a real command line run (cli-sdk-defaults.test.js): it records what each SDK connection the SDK core was
// asked to make was handed as its `host` option, and, when the process exits, writes that and whether the digest's maker and the Node
// hash port were loaded to the file SDK_HOST_RECORD names, as one JSON object:
//   { "connections": [{ "host": "absent" | "object" | ..., "keys": [...], "prototype": "null" | "Object" | "other" | null }],
//     "loaded": ["engine/transport/sdk-host-digest.js", ...] }
// The SDK core's exports are getters that cannot be redefined, so the core is put back into the module cache as a plain copy whose
// createDataverseConnection records its options and calls the core's own (helpers/cli-sdk-host-probe.js does the same in-process).
// The Node adapters load first, as scripts/host/sdk-bundle.js loads them.
const path = require('node:path');
const fs = require('node:fs');

const PLUGIN = path.resolve(__dirname, '../../../../../../plugins/model-apps');
const WATCHED = ['engine/transport/sdk-host-digest.js', 'engine/transport/sdk-host.js', 'scripts/host/node/ports/hash.js'];
const out = process.env.SDK_HOST_RECORD;
if (out) {
  require(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.node.cjs'));
  const corePath = require.resolve(path.join(PLUGIN, 'scripts/vendor/cds-maker-sdk.core.cjs'));
  const core = require(corePath);
  const connections = [];
  const copy = {};
  for (const key of Object.keys(core)) copy[key] = core[key];
  copy.createDataverseConnection = (options) => {
    const has = options !== null && typeof options === 'object' && Object.hasOwn(options, 'host');
    const host = has ? options.host : undefined;
    const isObject = host !== null && typeof host === 'object';
    const proto = isObject ? Object.getPrototypeOf(host) : undefined;
    connections.push({
      host: has ? typeof host : 'absent',
      keys: isObject ? Reflect.ownKeys(host).map(String).sort() : [],
      prototype: !isObject ? null : proto === null ? 'null' : proto === Object.prototype ? 'Object' : 'other',
    });
    return core.createDataverseConnection(options);
  };
  require.cache[corePath].exports = copy;
  process.on('exit', () => {
    const loaded = Object.keys(require.cache).map((file) => path.relative(PLUGIN, file).split(path.sep).join('/')).filter((rel) => WATCHED.includes(rel)).sort();
    fs.writeFileSync(out, JSON.stringify({ connections, loaded }));
  });
}
