// Runs a portable case (portable-cases.json) in the realm of the engine: under Node, in a bare V8 context, or in the script engine of a service.
// It needs nothing but the language. Evaluate this file as a classic script; its value is a function:
//
//   const runner = <this file>(<the value of engine.js>, <the exports of the SDK file>)
//   runner.run(<the case as JSON text>)  ->  a promise of JSON text { passed, runs: [{ signs, answer, sends, unexpected, faults }] }
//
// `passed` is: every answer is exactly the expected one, exactly the expected requests were sent, each as often, and no other, and each was a
// read and nothing more: a GET without a body, with no header but those of a read and, where the engine signs, the one token it was given
// (`faults` says what else there was). In which order requests of different tables are sent is not part of a case. A case that reads runs once for each way to sign that it names.
(function (engine, core) {
  'use strict';
  var ORIGIN = 'https://contoso.crm.dynamics.com';
  var ISSUED = { issuanceId: 'issuance-1', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: ORIGIN };

  var TOKEN = 'case-token-0123456789abcdef';
  // The headers a read of these operations may have (engine/transport/read-policy.js). Another one can change what is read, or as whom.
  var READ_HEADERS = ['accept', 'consistency', 'odata-maxversion', 'odata-version'];
  function faultsOf(call, signs) {
    var faults = [];
    if (call.method !== 'GET') faults.push('the method ' + call.method);
    if (call.body !== undefined) faults.push('a body');
    // A host that signs is handed pairs, a host that does not an object whose values may be lists.
    var pairs = signs === 'host' ? call.headers : Object.keys(call.headers).map(function (name) { return [name, call.headers[name]]; });
    var signed = 0;
    pairs.forEach(function (pair) {
      var name = String(pair[0]).toLowerCase();
      if (signs === 'engine' && name === 'authorization' && [].concat(pair[1]).join() === 'Bearer ' + TOKEN) signed += 1;
      else if (READ_HEADERS.indexOf(name) < 0) faults.push('the header ' + name);
    });
    if (signs === 'engine' && signed !== 1) faults.push('not signed once with the token it was given');
    return faults;
  }

  // JSON text with sorted member names, so that two values are compared and not two spellings.
  function sorted(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(sorted).join(',') + ']';
    return '{' + Object.keys(value).sort().map(function (name) { return JSON.stringify(name) + ':' + sorted(value[name]); }).join(',') + '}';
  }
  // The bytes of a JSON body. Every character outside ASCII is escaped, so one character is one byte and no encoder is needed.
  function bytesOf(body) {
    var text = JSON.stringify(body).replace(/[^\u0000-\u007f]/g, function (c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
    var bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
    return bytes;
  }

  function invocationOf(given, signs, log) {
    var next = 1;
    var left = {};
    Object.keys(given.replies).forEach(function (asked) { left[asked] = given.replies[asked].slice(); });
    var http = {
      audiences: ['dataverse'], idleTimeout: false, credentials: signs,
      send: function (call) {
        var asked = call.method + ' ' + call.url.slice(ORIGIN.length);
        log.sends.push(asked);
        faultsOf(call, signs).forEach(function (fault) { log.faults.push(asked + ': ' + fault); });
        var replies = left[asked];
        // The last reply to a request is given again when it is asked once more; the comparison of what was sent finds a request too many.
        var reply = replies === undefined || call.url.slice(0, ORIGIN.length) !== ORIGIN ? null : replies.length > 1 ? replies.shift() : replies[0];
        if (reply === null) {
          log.unexpected.push(asked);
          return Promise.resolve({ kind: 'not-sent', cause: 'refused-url' });
        }
        var answer = { kind: 'reply', status: reply.status, headers: { 'content-type': ['application/json'] }, body: bytesOf(reply.body) };
        if (signs === 'host') answer.attestation = Object.assign({}, ISSUED);
        return Promise.resolve(answer);
      },
    };
    if (signs === 'host') http.issuance = Object.assign({ organisation: ORIGIN }, ISSUED);
    else http.tokens = { identity: function () { return 'maker'; }, read: function () { return { token: TOKEN, expiresOn: 9000000, identity: 'maker' }; } };
    return {
      ports: {
        cancel: { isCancelled: function () { return false; }, subscribe: function () { return function () {}; } },
        clock: { now: function () { return 1000; }, sleep: function () { return Promise.resolve({ kind: 'elapsed' }); } },
        entropy: {
          uuid: function () { var id = ('00000000000' + next).slice(-12); next += 1; return '00000000-0000-4000-8000-' + id; },
          bytes: function (n) { return new Uint8Array(n); },
        },
        url: engine.createEngineUrl(),
        sdk: { core: core, attestation: { sha256: '0000000000000000000000000000000000000000000000000000000000000000', byteLength: 1 } },
        http: http,
      },
      target: ORIGIN, deadlineMs: 10000000, maxResponseBytes: 4000000, app: { uniqueName: given.app },
    };
  }

  function runOnce(given, signs) {
    var log = { signs: signs, answer: null, sends: [], unexpected: [], faults: [] };
    var hooks = Object.assign({}, given.hooks);
    if (signs !== null) hooks.invocation = invocationOf(given, signs, log);
    return engine.createEngine({ profile: 'hosting', url: engine.createEngineUrl(), pluginVersion: '99.0.0' }).run(given.request, hooks).then(function (answer) {
      log.answer = JSON.parse(JSON.stringify(answer));
      return log;
    });
  }

  return {
    run: function (text) {
      var given = JSON.parse(text);
      var ways = given.replies === undefined ? [null] : given.signing;
      return ways.reduce(function (before, signs) {
        return before.then(function (runs) { return runOnce(given, signs).then(function (run) { return runs.concat([run]); }); });
      }, Promise.resolve([])).then(function (runs) {
        var sends = sorted((given.sends || []).slice().sort());
        var passed = runs.length > 0 && runs.every(function (run) {
          return run.unexpected.length === 0 && run.faults.length === 0 && sorted(run.answer) === sorted(given.answer) && sorted(run.sends.slice().sort()) === sends;
        });
        return JSON.stringify({ passed: passed, runs: runs });
      });
    },
  };
})
