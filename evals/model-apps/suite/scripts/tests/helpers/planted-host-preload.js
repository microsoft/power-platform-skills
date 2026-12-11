'use strict';
// Preload (`node --require`) that makes this process report PLANTED_HOST as the machine's host name, for schedule-replay-host.test.js:
// a lock's owner record names the host that wrote it (host/process-owner.js ownerStamp), and the replays must read the same on every
// machine. ownerStamp asks `os.hostname` at call time through the module object, so replacing it here, before anything is loaded,
// gives every record the run writes the planted name.
const os = require('node:os');

const planted = process.env.PLANTED_HOST;
if (typeof planted !== 'string' || planted === '') throw new Error('planted-host-preload: PLANTED_HOST must name a host');
os.hostname = () => planted;
