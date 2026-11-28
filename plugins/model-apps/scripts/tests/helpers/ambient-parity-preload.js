'use strict';
// `--require`d into a route-oracle run on today's route, after the recorder, as the engine route's run is given
// helpers/engine-route-preload.js: it only records what the HTTP client and the whole build ask to wait and the jitter each draws
// for it (helpers/route-parity-clock.js, without the logical clock), so the two routes' waits can be compared and the engine run
// given the same draws. Every wait and draw is delegated unchanged; the route, the clock and the recorder's bridge are not touched
// (the recorder makes its bridge only for the engine preload itself). Its one write, <work>/route-sleeps.json at exit, is a mark
// in the stream, which helpers/route-parity.js takes out before comparing; with the sidecar on, its lines go there as well.
const path = require('node:path');

const config = global.__modelAppsRouteOracleConfig;
if (!config || typeof config.events !== 'string') throw new Error('ambient-parity-preload: load it after the route oracle\'s recorder, in a run it started');

require('./route-parity-clock.js').installRouteClock({ Module: require('node:module'), pluginDir: config.pluginDir, workDir: path.dirname(config.events), logical: false, globals: globalThis, evidence: global.__modelAppsRouteOracleEvidence || null });