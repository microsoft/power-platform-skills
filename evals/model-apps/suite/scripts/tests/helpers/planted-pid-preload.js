'use strict';
// Preload (`node --require`) that makes this process report PLANTED_PID as its process id, for schedule-replay-pid.test.js: the
// replays' traces mask the process id the product writes into temporary file names, and a test cannot wait for the operating system to
// hand out the id that collides with digits in a recording. process.pid is an own, configurable data property, so redefining it here,
// before anything is loaded, gives the product and the trace masker the same id.
const planted = Number(process.env.PLANTED_PID);
if (!Number.isInteger(planted) || planted <= 0) throw new Error(`planted-pid-preload: PLANTED_PID must be a positive integer, got ${process.env.PLANTED_PID}`);
Object.defineProperty(process, 'pid', { value: planted, writable: false, enumerable: true, configurable: true });
