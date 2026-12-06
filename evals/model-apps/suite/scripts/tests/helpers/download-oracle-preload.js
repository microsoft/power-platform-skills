'use strict';
// A `node --require` preload for the download oracle (download-oracle.js): the process's https agent keeps ONE socket, so one request
// is on the wire at a time and the order requests are dispatched in is decided by the code alone, not by which of two concurrent
// answers won a race on the loopback. Load it after socket-spy-preload.js, which forwards every request on the global agent.
const https = require('node:https');

https.globalAgent.maxSockets = 1;
