'use strict';
// Preloaded (`node --require <this file> <script>`) into a real pcf command so its connection to Dataverse fails the way an unknown or
// unreachable host does, before any request leaves the machine. Node's HTTP clients resolve the host through dns.lookup, and a host that
// does not resolve fails with
//   Error: getaddrinfo ENOTFOUND contoso.crm.dynamics.com   (code 'ENOTFOUND', syscall 'getaddrinfo')
// which this answers for every host. PCF_FAKE_DNS_SUFFIX, when set, is appended to that message: a test plants a value there to see
// what becomes of a secret that a network error quotes.
const dns = require('node:dns');

function notFound(hostname) {
  const suffix = process.env.PCF_FAKE_DNS_SUFFIX ? ` ${process.env.PCF_FAKE_DNS_SUFFIX}` : '';
  return Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}${suffix}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname });
}

dns.lookup = function lookup(hostname, options, callback) {
  const done = typeof options === 'function' ? options : callback;
  process.nextTick(() => done(notFound(hostname)));
  return {};
};
dns.promises.lookup = async (hostname) => {
  throw notFound(hostname);
};
