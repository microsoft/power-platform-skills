'use strict';
// `--require`d into a child that runs the build command line: records each compile of the build route's three lazy targets
// (helpers/engine-edges.js recordEdges) and at exit writes the list to the file ENGINE_EDGE_LOG names. It is passive.
const fs = require('node:fs');
const { recordEdges } = require('./engine-edges.js');

const out = process.env.ENGINE_EDGE_LOG;
if (!out) throw new Error('engine-edge-witness-preload: set ENGINE_EDGE_LOG');
const records = recordEdges();
process.on('exit', () => fs.writeFileSync(out, JSON.stringify(records)));
