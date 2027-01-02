'use strict'; // @test area=download layer=unit kind=behaviour
// An earlier app-spec.json larger than the sources port's own bound (64 MiB), on the download command line (download-model-app.js
// main). The older read opened it whole with fs.readFileSync; the command line reads it through the Node sources port with the
// bound a local run's earlier spec takes (prior-snapshot.js LOCAL_PRIOR_SPEC_MAX_BYTES), so the language it pins still guards the
// download. Kept in a file of its own: it writes a file of some 65 MiB (spaces, which JSON reads as nothing), and removes it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { constants } = require('node:buffer');
const { main } = require('../../../../../../plugins/model-apps/scripts/download-model-app.js');
const { MAX_SOURCE_BYTES } = require('../../../../../../plugins/model-apps/engine/ports/sources.js');
const { LOCAL_PRIOR_SPEC_MAX_BYTES } = require('../../../../../../plugins/model-apps/engine/read/prior-snapshot.js');
const { capturePrior } = require('../../../../../../plugins/model-apps/scripts/host/app-read-download.js');

test('the local bound on the earlier spec is no more than the longest string this Node decodes, and more than the port\'s own', () => {
  assert.ok(LOCAL_PRIOR_SPEC_MAX_BYTES <= constants.MAX_STRING_LENGTH);
  assert.ok(LOCAL_PRIOR_SPEC_MAX_BYTES > MAX_SOURCE_BYTES);
});

// The exact size the older read took whole: fs.readFileSync(path, 'utf8') refuses a file whose byte length is AT or above the longest
// string this Node makes, whatever its text. The size is stubbed at the name's lstat, so no file that large is written: a size the
// capture admits reaches the file's read (where the test stops it), and a size it refuses is too large and is never opened.
test('the earlier spec is admitted one byte below the longest string this Node makes, and refused at it, before sign-in', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-prior-bound-'));
  const lstatSync = fs.lstatSync;
  try {
    fs.writeFileSync(path.join(out, 'app-spec.json'), '{}');
    for (const [size, admitted] of [[constants.MAX_STRING_LENGTH - 1, true], [constants.MAX_STRING_LENGTH, false]]) {
      fs.lstatSync = function stubbed(p, ...rest) {
        const st = lstatSync.call(this, p, ...rest);
        if (path.basename(String(p)) !== 'app-spec.json' || !st.isFile()) return st;
        return Object.create(st, { size: { value: typeof st.size === 'bigint' ? BigInt(size) : size } });
      };
      let reached = false;
      const between = (stage, logical) => {
        if (stage !== 'listed' || logical !== 'app-spec.json') return;
        reached = true;
        throw Object.assign(new Error('stopped at the read'), { code: 'ESTOPPED' });
      };
      let prior;
      try {
        prior = await capturePrior(out, { deps: { between } });
      } finally {
        fs.lstatSync = lstatSync;
      }
      assert.equal(reached, admitted, `${size} bytes`);
      assert.match(prior.refusal.error, admitted ? /\(ESTOPPED\)/ : /could not be read whole \(too-large\)/, `${size} bytes: ${prior.refusal.error}`);
    }
  } finally {
    fs.lstatSync = lstatSync;
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a valid spec over 64 MiB pinning a language, with another --language-code: refused for the conflict, nothing sent', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-prior-large-'));
  try {
    const specPath = path.join(out, 'app-spec.json');
    const head = Buffer.from('{"languageCode":1033');
    const pad = Buffer.alloc(1024 * 1024, 0x20);
    const fd = fs.openSync(specPath, 'w');
    try {
      fs.writeSync(fd, head);
      for (let i = 0; i < 65; i += 1) fs.writeSync(fd, pad);
      fs.writeSync(fd, Buffer.from('}\n'));
    } finally {
      fs.closeSync(fd);
    }
    const size = fs.statSync(specPath).size;
    assert.ok(size > MAX_SOURCE_BYTES);
    {
      const route = 'engine';
      const sent = [];
      const results = [];
      let preflights = 0;
      await main({
        argv: ['--env', 'https://contoso.crm.dynamics.com', '--app', 'contoso_app', '--out', out, '--language-code', '3082'],
        stderr: { write: () => true },
        exit: () => {},
        emitResult: (ok, payload) => results.push({ ok, payload }),
        preflightAuth: async () => { preflights += 1; return { ok: true }; },
        transport: { request: async (req) => { sent.push(req); return { error: 'not reachable in this test' }; }, getToken: () => 'token-0123456789' },
      });
      assert.equal(results.length, 1, route);
      assert.equal(results[0].ok, false, route);
      assert.equal(results[0].payload.code, 'navigation-language-conflict', `${route}: ${JSON.stringify(results[0].payload)}`);
      assert.equal(preflights, 0, route);
      assert.equal(sent.length, 0, route);
      assert.equal(fs.statSync(specPath).size, size, route);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
