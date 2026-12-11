'use strict';
// A `node --require` preload that notes, in ONE order, what a command line prints on stderr and each request it hands to Node's
// `https.request`: so a test can see whether a line was printed before or after a request left, which neither stream nor the server
// alone shows. Load it after the socket spy (socket-spy-preload.js), whose `https.request` it then wraps.
// STREAM_ORDER_LOG names the file the list is written to as the process exits: `say <text>` for each stderr write, `send <METHOD>
// <path>` for each request.
const fs = require('node:fs');
const https = require('node:https');

const order = [];
const realWrite = process.stderr.write;
process.stderr.write = function noted(chunk, ...rest) {
  order.push(`say ${String(chunk)}`);
  return realWrite.call(this, chunk, ...rest);
};
const realRequest = https.request;
https.request = function notedRequest(target, options, callback) {
  const opts = typeof target === 'string' || target instanceof URL ? options : target;
  const url = typeof target === 'string' || target instanceof URL ? new URL(String(target)) : null;
  const method = (opts && typeof opts === 'object' && opts.method) || 'GET';
  order.push(`send ${method} ${url ? url.pathname + url.search : (opts && opts.path) || '/'}`);
  return realRequest.call(this, target, options, callback);
};

process.on('exit', () => {
  if (process.env.STREAM_ORDER_LOG) fs.writeFileSync(process.env.STREAM_ORDER_LOG, JSON.stringify(order));
});
