'use strict';
// The in-memory environment of one app.verify case (engine/contract/app-verify-ports.js), as source evaluated on Node and in a bare-V8
// realm alike: ONE function that names nothing outside its arguments, so a proof evaluates its text in the realm (`(${caseEnvironment})`).
// Every member call is noted with the JSON-safe part of its arguments; the reader the run builds and the clients it opens are the run's
// own and are noted by name only. A case: `workspace` ('link' | 'missing' | absent), `fault` (verifySpec rejects with it), `leftOnDisk`
// and `report`. Used by engine/tests/app-verify-bare-v8.test.js and engine/tests/hosted-engine-url-bare-v8.test.js.
function caseEnvironment(c, calls) {
  const note = (...entry) => { calls.push(entry); };
  const host = {};
  for (const name of ['readTranslationLabels', 'readLiveForm', 'readLiveDashboard', 'readLiveRule', 'readLiveBpf', 'configurationCheck', 'parseUrlFacts', 'ambientThemeRunFor', 'setTimer', 'clearTimer']) {
    host[name] = () => { note('reader.' + name); };
  }
  return {
    checkWorkspace: (dir) => {
      note('checkWorkspace', dir);
      if (c.workspace === 'link') throw Object.assign(new Error('refusing to use the workspace: it is a link'), { reason: 'link' });
      if (c.workspace === 'missing') throw Object.assign(new Error('the workspace could not be inspected'), { reason: 'uninspectable' });
    },
    workspaceRefusal: (err) => { note('workspaceRefusal', err.message); return err; },
    clientAuth: (auth) => { note('clientAuth', Object.keys(auth)); return auth; },
    openClient: (env, auth) => { note('openClient', env, Object.keys(auth)); return { client: 'run' }; },
    openSession: (env, client, prefix) => {
      note('openSession', env, client, prefix);
      return Promise.resolve({ sdk: { session: 'run' }, dispose() { note('session.dispose'); } });
    },
    openPageBackend: (env, options) => {
      note('openPageBackend', env, Object.keys(options));
      return { dispose(o) { note('genpage.dispose', o); return Promise.resolve(c.leftOnDisk ? { left: ['/temp/genpage-1'] } : {}); } };
    },
    environmentOrigin: (env) => { note('environmentOrigin', env); return env; },
    readBaseline: (dir, key) => { note('readBaseline', dir, key); return null; },
    readVerifyManifest: (key) => { note('readVerifyManifest', key); return { revision: 0, groups: [], pending: [], invalid: [] }; },
    specFolder: (specPath) => { note('specFolder', specPath); return '/apps/orders'; },
    isolatedReader: (env, options) => { note('isolatedReader', env, Object.keys(options)); return () => Promise.reject(new Error('not read')); },
    readerHost: () => { note('readerHost'); return host; },
    verifySpec: (spec, reader, options) => {
      note('verifySpec', spec.app.name, typeof reader, options);
      if (c.fault) return Promise.reject(Object.assign(new Error(c.fault), { statusCode: 500 }));
      return Promise.resolve(c.report);
    },
  };
}

module.exports = { caseEnvironment };
