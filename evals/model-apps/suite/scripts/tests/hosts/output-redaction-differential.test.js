'use strict'; // @test area=hosts layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The redaction of host/output-redaction.js, byte for byte, against the module as it was released before it was split into a pure rule
// and a Node binding (fixtures/output-redaction-fe40289db.js.txt, the file at that commit, loaded from its text). The rule is what keeps
// an access token out of everything the plugin writes, so a change to how it reads — the three numbers its reader passes between its
// helpers used to be module variables, and are now a register the caller owns — must change nothing it answers: the same text, the same
// masked bytes, the same writes to a guarded stream however the writes are cut, and the same answers when two redactions interleave.
//
// Interleaving, before: the three numbers were set by every read before they were looked at, and the reader never calls out between the
// two, so a redaction that ran inside another (a stream whose write writes to a second guarded stream) could not see the other's
// numbers. The cases below interleave two guarded streams, nest one inside the other's write and alternate two token sets, and hold
// the released module's answers to be the answers now.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { inspect } = require('node:util');

const current = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { TOKEN, LEADING_N_TOKEN } = require('../helpers/synthetic-token.js');

// Compiled as if it sat beside today's binding, so its relative requires (the engine's token-scrub and stored-text-scrub) resolve.
// Loading it has no effect on the process: its guards go on only when a token is noted, and no test here notes one.
function loadReleased() {
  const file = path.join(PLUGIN_ROOT, 'scripts', 'lib', 'output-redaction.released-fe40289db.js');
  const source = fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'output-redaction-fe40289db.js.txt'), 'utf8');
  const released = new Module(file, module);
  released.filename = file;
  released.paths = Module._nodeModulePaths(path.dirname(file));
  released._compile(source, file);
  return released.exports;
}
const released = loadReleased();

// A fixed generator, so a failure names a case that can be run again.
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const randomToken = (next, length) => Array.from({ length }, () => BASE64URL[Math.floor(next() * BASE64URL.length)]).join('');

const next = generator(0x5eed);
const OTHER = `${randomToken(next, 36)}.${randomToken(next, 41)}.${randomToken(next, 30)}`;
// A token the reader cannot read (white space and a backslash in it): searched for literally.
const UNREADABLE = `abc def\\ghi${randomToken(next, 20)}`;
const TOKEN_SETS = [[TOKEN], [LEADING_N_TOKEN], [TOKEN, OTHER], [OTHER, UNREADABLE], [randomToken(next, 16)], []];

// The ways a text can carry a token, each a function of the token.
const escapeAll = (text, at) => [...text].map((c, i) => (i % at === 0 ? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}` : c)).join('');
const FORMS = [
  (t) => t,
  (t) => `Authorization: Bearer ${t}\r\nHost: contoso.crm.dynamics.com`,
  (t) => `https://contoso.crm.dynamics.com/api/data/v9.2/x?access_token=${encodeURIComponent(t)}&sig=1`,
  (t) => `https://contoso.crm.dynamics.com/?token=${t.replace(/[.\-_]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
  ...[0, 1, 2].flatMap((pad) => [
    (t) => Buffer.from('x'.repeat(pad) + t).toString('base64'),
    (t) => Buffer.from('y'.repeat(pad) + t).toString('base64url'),
  ]),
  (t) => JSON.stringify({ error: { message: `rejected ${t}` } }),
  (t) => JSON.stringify(JSON.stringify({ body: `bearer ${t}/` })),
  (t) => `{"m":"${escapeAll(t, 3)}"}`,
  (t) => `x\\${t}\\n${t.slice(0, 30)}\\/y`,
  (t) => t.match(/.{1,8}/g).join('\r\n '),
  (t) => inspect({ body: `Rejected bearer ${t.slice(0, 20)}\r\n${t.slice(20)}\r\n` }, { breakLength: 40 }),
  (t) => inspect({ body: `Rejected bearer ${t}\r\n tail` }, { colors: true, breakLength: 30 }),
  (t) => inspect({ body: `bearer ${t}` }, { maxStringLength: 30 }),
  (t) => `${t.slice(0, 40)}...`,
  (t) => `${t.slice(0, 30)}… and ${t.slice(-28)} later`,
  (t) => `${t.slice(-30)} started the write`,
  (t) => t.replace(/./g, (c) => `&#${c.charCodeAt(0)};`).slice(0, 200),
  (t) => `Accès refusé 日本語 🧪 ${t} — fin \ud800 lone`,
  (t) => `line one\nline two ${t}\nline three \\\\\\u0073${t.slice(1)}`,
];

function corpus(tokens) {
  const token = tokens[0] || TOKEN;
  const texts = FORMS.map((form) => form(token));
  const noise = generator(token.length);
  for (let i = 0; i < 12; i += 1) {
    const pieces = Array.from({ length: 6 }, () => {
      const pick = Math.floor(noise() * 5);
      if (pick === 0) return token.slice(0, Math.floor(noise() * token.length));
      if (pick === 1) return token.slice(Math.floor(noise() * token.length));
      if (pick === 2) return '\\'.repeat(1 + Math.floor(noise() * 4)) + 'u00';
      if (pick === 3) return FORMS[Math.floor(noise() * FORMS.length)](token);
      return randomToken(noise, Math.floor(noise() * 30));
    });
    texts.push(pieces.join(noise() < 0.5 ? ' ' : ''));
  }
  return texts;
}

const both = (fn) => [fn(released), fn(current)];
const asBytes = (value) => (value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') : value);

test('the released and the current redaction answer every text, with and without edges, the same', () => {
  let cases = 0;
  let redacted = 0;
  for (const tokens of TOKEN_SETS) {
    for (const text of corpus(tokens)) {
      for (const options of [undefined, { edges: true }, { edges: true, from: 1 }, { edges: true, from: 3 }]) {
        const [was, now] = both((m) => m.redactTokens(text, tokens, options));
        assert.equal(now, was, `tokens ${JSON.stringify(tokens)}, ${JSON.stringify(options)}: ${JSON.stringify(text.slice(0, 120))}`);
        cases += 1;
        if (now !== text) redacted += 1;
      }
    }
    assert.deepEqual(current.spellingsOf(tokens[0] || TOKEN), released.spellingsOf(tokens[0] || TOKEN));
  }
  // The corpus must reach the reader's every path, not only texts it leaves as they are.
  assert.ok(cases > 700 && redacted > cases / 2, `${redacted} of ${cases} redacted`);
});

test('the released and the current masking answer every text as bytes — whole and as a view at an offset — the same', () => {
  for (const tokens of TOKEN_SETS) {
    for (const text of corpus(tokens)) {
      const whole = Buffer.from(`..${text}`, 'utf8');
      for (const bytes of [whole.subarray(2), new Uint8Array(whole.buffer, whole.byteOffset + 1, whole.length - 1)]) {
        for (const options of [undefined, { edges: true }, { edges: true, from: 2 }]) {
          const [was, now] = both((m) => asBytes(m.maskTokenBytes(bytes, tokens, options)));
          assert.equal(now, was, `${JSON.stringify(options)}: ${JSON.stringify(text.slice(0, 120))}`);
        }
      }
    }
  }
});

test('a very long text, and a long run of backslashes, are redacted the same', () => {
  const tokens = [TOKEN, OTHER];
  const long = `${'ordinary words \\n and \\u0073ome escapes '.repeat(20000)}${TOKEN}${'\\'.repeat(5000)}${OTHER.slice(0, 40)}`;
  const [was, now] = both((m) => m.redactTokens(long, tokens, { edges: true }));
  assert.equal(now, was);
  assert.ok(!now.includes(TOKEN));
});

// A stream guarded by the module's own guardStream, redacting with the given tokens: the writes it makes reach `sink`.
function guarded(m, tokens, sink, then) {
  const stream = {
    write(chunk) {
      sink.push(typeof chunk === 'string' ? chunk : `<${asBytes(chunk)}>`);
      if (then) then(chunk);
      return true;
    },
  };
  m.guardStream(stream, (chunk, { from = 0 } = {}) =>
    (typeof chunk === 'string' ? m.redactTokens(chunk, tokens, { edges: true, from }) : m.maskTokenBytes(chunk, tokens, { edges: true, from })));
  return stream;
}

test('a text written to a guarded stream in two pieces, cut at every offset, as text and as bytes, writes the same', () => {
  for (const tokens of [[TOKEN], [LEADING_N_TOKEN, OTHER]]) {
    const token = tokens[0];
    // An escape cut by the write before a token's end, a token's start or another escape: the stream finishes the escape (finishEscape)
    // and reads the next write from after it, so where it says the escape ends decides what is taken out at that write's start.
    const escapes = [`\\u0073${token.slice(-30)} rest`, `ok \\\\/${token.slice(-28)}`, `"${token.slice(0, 30)}\\n${token.slice(30)}\\x41"`];
    for (const text of [...escapes, ...corpus(tokens).filter((t) => t.length < 300).slice(0, 10)]) {
      const [was, now] = both((m) => {
        const sink = [];
        for (let cut = 0; cut <= text.length; cut += 1) {
          const stream = guarded(m, tokens, sink);
          stream.write(text.slice(0, cut));
          stream.write(text.slice(cut));
          const bytes = Buffer.from(text, 'utf8');
          const at = Math.min(cut, bytes.length);
          stream.write(bytes.subarray(0, at));
          stream.write(bytes.subarray(at));
        }
        return sink;
      });
      assert.deepEqual(now, was, JSON.stringify(text.slice(0, 120)));
    }
  }
});

test('a text written in many small pieces writes the same', () => {
  const text = corpus([TOKEN]).join('\n');
  for (const size of [1, 2, 3, 5, 7, 13]) {
    const [was, now] = both((m) => {
      const sink = [];
      const stream = guarded(m, [TOKEN], sink);
      for (let at = 0; at < text.length; at += size) stream.write(text.slice(at, at + size));
      return sink;
    });
    assert.deepEqual(now, was, `pieces of ${size}`);
  }
});

test('two redactions that interleave — two streams written in turn, and one written from inside the other — answer as before', () => {
  const text = corpus([TOKEN]).join('\n');
  const [was, now] = both((m) => {
    const sinkA = [];
    const sinkB = [];
    const b = guarded(m, [OTHER, LEADING_N_TOKEN], sinkB);
    // A's sink writes the same piece, reversed, to B while A's write is still running.
    const a = guarded(m, [TOKEN], sinkA, (chunk) => {
      if (typeof chunk === 'string') b.write([...chunk].reverse().join(''));
    });
    const plain = guarded(m, [TOKEN, OTHER], sinkB);
    for (let at = 0; at < text.length; at += 7) {
      a.write(text.slice(at, at + 7));
      plain.write(`${OTHER.slice(at % 20)}\\u00${text.slice(at, at + 3)}`);
      b.write(text.slice(at, at + 5));
    }
    return [sinkA, sinkB];
  });
  assert.deepEqual(now, was);
});
