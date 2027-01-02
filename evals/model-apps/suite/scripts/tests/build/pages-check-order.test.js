'use strict'; // @test area=build layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The order in which the pages phase's parser check (engine/build/writer/pages-create.js refuseParserlessReader) and the entry's
// (refuseParserlessBuild) read each page source, ask the page reader and read the spec's page metadata, for every caller. A programmatic
// caller - any caller of the engine but the plugin's own command line - gets the check exactly as it was: every source read first, then
// every page asked, in the order of the pages. The command line's own pages phase (`pageCheck: 'streaming'`, which only the engine entry
// pair scripts/host/sdk-build.js composes for build-model-app.js carries) lets the text of a page go as soon as it is proved that the
// reader would read it without its parser; every other page keeps its first-read text and is asked as before. Each case below pins the
// read trace and the outcome on both routes; the command line's route may skip asking the reader about a page it let go (a lexer call),
// and nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PLUGIN = path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps');
const { createPageViews } = require(path.join(PLUGIN, 'engine', 'features', 'pages', 'typescript-views.js'));
const { refuseParserlessReader, refuseParserlessBuild } = require(path.join(PLUGIN, 'engine', 'build', 'writer', 'pages-create.js'));
const { pagesPhase } = require(path.join(PLUGIN, 'engine', 'build', 'writer', 'pages.js'));
const { entriesOver } = require(path.join(PLUGIN, 'engine', 'build', 'entry-pair.js'));
const { nodeWriterPorts, nodeWriterDefaults } = require(path.join(PLUGIN, 'scripts', 'host', 'sdk-build.js'));
const { PARSERLESS_CASES, parserlessTranscript } = require('../../../engine/tests/helpers/pages-create-cases.js');

// A construct only the parser settles (a generic call signature: the lexer cannot tell `<U>` from an element), and an ordinary page.
const UNSETTLED = 'interface Api { <U>(x: U): U; }\n';
const ORDINARY = 'export default function Page() { return null; }\n';
// A source that reads without the parser, and whose resolved copy - the 36-character stand-in id in the place of `PAGEREF_X` - does not:
// the lexer's look-ahead from the navigation call reaches the regular expression only once the id is longer.
const RESOLVED_ONLY = `if (Xrm.Navigation.navigateTo({pageType:"generative",pageId:"PAGEREF_X"})${' '.repeat(1930)}) /abc/.test("x");`;
const ENOENT = (file) => Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: 'ENOENT' });
const NO_PARSER = () => Object.assign(new Error('No TypeScript parser was handed to the page reader.'), { code: 'PAGE_PARSER_UNAVAILABLE' });
const pageSpec = (name, extra = {}) => ({ key: name.toLowerCase(), name, source: { kind: 'tsx', codeFile: `${name}.tsx` }, navigatesTo: [], ...extra });

// Every source starts with `/* <name> */`, so the reader's events can name the page it was asked about.
const pageOf = (src) => (/^\/\* (\w+) \*\//.exec(String(src)) || [])[1];
// The files port over `table` (name -> text, or a function answering the text of each read, which may throw), recording each read.
function filesOver(table, events) {
  return {
    appSource: (appDir, codeFile) => `${appDir}/${codeFile}`,
    readBytes: (file) => {
      const name = file.slice('/app/'.length).replace(/\.tsx$/, '');
      events.push(['read', name]);
      const text = typeof table[name] === 'function' ? table[name]() : table[name];
      if (text === undefined) throw ENOENT(file);
      return Buffer.from(`/* ${name} */\n${text}`, 'utf8');
    },
  };
}
// The page readers, each question recorded: the stock reader with no parser unless another is given.
const asked = (events, views = createPageViews()) => ({
  guessedPageViews: (src, options) => { events.push(['ask', pageOf(src)]); return views.guessedPageViews(src, options); },
  parser: views.parser,
});
const named = (error) => (error.code === 'pages-parser-unavailable' ? `refused ${/^page "([^"]+)"/.exec(error.message)[1]}` : error.code || error.name);

// The phase's check alone, on the route a programmatic caller takes (no `pageCheck`) or on the command line's. `table` may be a function making a fresh table for each run.
function phaseCheck({ pages, table, readers = asked, streaming = false, events = [] }) {
  const callInputs = { ports: { pageViews: readers(events), files: filesOver(typeof table === 'function' ? table() : table, events) } };
  if (streaming) callInputs.pageCheck = 'streaming';
  let outcome = 'passed';
  try { refuseParserlessReader({ spec: { pages }, opts: { appDir: '/app' }, callInputs }); } catch (error) { outcome = named(error); }
  return { events, outcome };
}
// What the command line's route may leave out: a question to the reader about a page whose text it let go.
const withoutAsks = ({ events, outcome }) => ({ events: events.filter(([kind]) => kind !== 'ask'), outcome });
function bothRoutes(c) {
  const programmatic = phaseCheck(c);
  const streamed = phaseCheck({ ...c, streaming: true });
  assert.deepStrictEqual(withoutAsks(streamed), withoutAsks(programmatic), 'the command line\'s route reads and answers as every other caller\'s');
  const kept = streamed.events.filter(([kind]) => kind === 'ask');
  assert.deepStrictEqual(kept, programmatic.events.filter((e) => e[0] === 'ask' && kept.some((k) => k[1] === e[1])), 'and asks about the pages it kept as every other caller\'s route asks');
  return programmatic;
}

test('a source read once fails and is not read again: each page is read once, in order, and the first page needing the parser is refused', () => {
  // `Gone` cannot be read and is the only page naming the target `x`. `A` needs the parser on its first read and would not on a second.
  const pages = [pageSpec('Gone', { navigatesTo: [{ targetKey: 'x' }] }), pageSpec('A'), pageSpec('B')];
  const changing = () => { let reads = 0; return () => (reads++ === 0 ? UNSETTLED + ORDINARY : ORDINARY); };
  const failing = () => { let reads = 0; return () => { if (reads++ === 0) return UNSETTLED + ORDINARY; throw ENOENT('/app/A.tsx'); }; };
  for (const second of [changing, failing]) {
    const out = bothRoutes({ pages, table: () => ({ A: second(), B: UNSETTLED + ORDINARY }) });
    assert.deepStrictEqual(out, { events: [['read', 'Gone'], ['read', 'A'], ['read', 'B'], ['ask', 'A']], outcome: 'refused A' });
  }
});

test('a page whose resolved copy alone needs the parser is refused only when a page names its target', () => {
  const run = (targetKey) => bothRoutes({ pages: [pageSpec('A', { navigatesTo: [{ targetKey }] }), pageSpec('B')], table: { A: RESOLVED_ONLY, B: ORDINARY } });
  const present = run('X');
  // Both sources are read before the reader is asked about either: each page as many times as its scan and resolve need.
  const readsFirst = ({ events }) => [events.slice(0, 2), events.slice(2).every(([kind]) => kind === 'ask')];
  assert.equal(present.outcome, 'refused A');
  assert.deepStrictEqual(readsFirst(present), [[['read', 'A'], ['read', 'B']], true]);
  const absent = run('other');
  assert.equal(absent.outcome, 'passed');
  assert.deepStrictEqual(readsFirst(absent), [[['read', 'A'], ['read', 'B']], true]);
});

test('a reader asked only after every source is read: one that gains its parser while the sources are read passes, and the phase goes on', async () => {
  // The reader has no parser until `B` is read; `A` needs it. Every source is read before any page is asked, so `A` is asked of a reader
  // that has its parser.
  const parsed = nodeWriterPorts().pageViews;
  const gaining = (events) => {
    let views = createPageViews();
    const files = filesOver({ A: UNSETTLED + ORDINARY, B: ORDINARY }, events);
    const readBytes = files.readBytes;
    files.readBytes = (file) => { const bytes = readBytes(file); if (file.endsWith('/B.tsx')) views = parsed; return bytes; };
    return { files, pageViews: { guessedPageViews: (src, options) => { events.push(['ask', pageOf(src)]); return views.guessedPageViews(src, options); }, parser: false } };
  };
  const phase = async (streaming) => {
    const events = [];
    const { files, pageViews } = gaining(events);
    const callInputs = phaseInputs({ pages: [pageSpec('A'), pageSpec('B')], files, pageViews, events });
    if (streaming) callInputs.pageCheck = 'streaming';
    try { await pagesPhase(callInputs, { result: { created: { app: 'app-1' } } }); return { events }; } catch (error) { return { events, halt: named(error) }; }
  };
  const programmatic = await phase(false);
  assert.deepStrictEqual(programmatic.events.slice(0, 4), [['read', 'A'], ['read', 'B'], ['ask', 'A'], ['ask', 'B']]);
  assert.deepStrictEqual(programmatic.events.slice(4).filter(([kind]) => kind.startsWith('leases.') || kind.startsWith('genpage.')), [['leases.workspaceOf'], ['leases.acquirePages'], ['genpage.enumerateEnv']]);
  assert.equal(programmatic.halt, 'pages-existence-failed');
  const streamed = await phase(true);
  assert.deepStrictEqual(streamed.events.slice(0, 3), [['read', 'A'], ['read', 'B'], ['ask', 'A']]);
  assert.deepStrictEqual(streamed.events.slice(3).filter(([kind]) => kind !== 'ask'), programmatic.events.slice(4).filter(([kind]) => kind !== 'ask'));
  assert.equal(streamed.halt, programmatic.halt);
});

// The pages phase's inputs, its lease, records and backend recorded; the page listing fails, so the phase stops once it has asked.
function phaseInputs({ pages, files, pageViews, events }) {
  return {
    spec: { schemaVersion: 2, solution: { publisherPrefix: 'contoso' }, app: { name: 'Tickets' }, pages },
    opts: {
      env: 'https://contoso.crm.dynamics.com', appDir: '/app', workspaceDir: '/ws', warn: (line) => events.push(['warn', line]),
      genpage: {
        async enumerateEnv() { events.push(['genpage.enumerateEnv']); return { ok: false, error: 'the page listing answered 503', cause: { status: 503 } }; },
        async create() { events.push(['genpage.create']); throw new Error('not reached'); },
      },
    },
    provision: {},
    phases: ['pages'],
    has: () => true,
    ports: {
      leases: {
        workspaceOf: (opts) => { events.push(['leases.workspaceOf']); return opts.workspaceDir; },
        acquirePages: () => { events.push(['leases.acquirePages']); return { release: () => events.push(['lease.release']) }; },
      },
      stores: { pageOwnership: new Proxy({}, { get: (_, member) => () => { events.push([`pageOwnership.${String(member)}`]); } }) },
      diagnostics: { line: () => {} },
      files,
      hash: { sha256Hex: () => '0'.repeat(64) },
      pageViews,
    },
  };
}

test('the entry\'s check reads an unreadable page once and refuses it; a readable one it cannot walk is left to the build', () => {
  const entry = (table) => {
    const events = [];
    const ports = { pageViews: createPageViews(), files: filesOver(table, events) };
    try {
      return { events, same: refuseParserlessBuild(ports, { pages: [pageSpec('P', { navigatesTo: [null] })] }, { apply: true, appDir: '/app' }, ['pages']) === ports };
    } catch (error) {
      return { events, halt: named(error) };
    }
  };
  assert.deepStrictEqual(entry({}), { events: [['read', 'P']], halt: 'pages-source-unreadable' });
  assert.deepStrictEqual(entry({ P: ORDINARY }), { events: [['read', 'P']], same: true });
});

test('a page\'s key is read where every other caller\'s route reads it, after every source: a getter that throws the parser\'s error refuses that page', () => {
  const run = (streaming) => {
    const events = [];
    const a = pageSpec('A', { navigatesTo: [{ targetKey: 'b' }] });
    Object.defineProperty(a, 'key', { get: () => { events.push(['key', 'A']); throw NO_PARSER(); } });
    return phaseCheck({ pages: [a, pageSpec('B')], table: { A: ORDINARY, B: ORDINARY }, streaming, events });
  };
  assert.deepStrictEqual(run(false), { events: [['read', 'A'], ['read', 'B'], ['ask', 'A'], ['key', 'A']], outcome: 'refused A' });
  assert.deepStrictEqual(run(true), { events: [['read', 'A'], ['read', 'B'], ['key', 'A']], outcome: 'refused A' });
});

test('pages handed as an array with its own iterator are walked once, through it, on both routes', () => {
  const run = (streaming) => {
    const events = [];
    const pages = [pageSpec('A'), pageSpec('B')];
    Object.defineProperty(pages, Symbol.iterator, { value: function* walk() { events.push(['iterate']); yield pages[1]; yield pages[0]; } });
    return phaseCheck({ pages, table: { A: UNSETTLED + ORDINARY, B: ORDINARY }, streaming, events });
  };
  assert.deepStrictEqual(run(false), { events: [['iterate'], ['read', 'B'], ['read', 'A'], ['ask', 'B'], ['ask', 'A']], outcome: 'refused A' });
  assert.deepStrictEqual(run(true), { events: [['iterate'], ['read', 'B'], ['read', 'A'], ['ask', 'A']], outcome: 'refused A' });
});

test('the stock cases answer on the command line\'s route as on every other caller\'s', () => {
  const pageViews = createPageViews();
  const sha256Hex = nodeWriterPorts().hash.sha256Hex;
  const streamed = (pagesRun) => refuseParserlessReader({ ...pagesRun, callInputs: { ...pagesRun.callInputs, pageCheck: 'streaming' } });
  assert.deepStrictEqual(parserlessTranscript({ refuseParserlessReader: streamed, sha256Hex, pageViews }), parserlessTranscript({ refuseParserlessReader, sha256Hex, pageViews }));
  assert.ok(Object.keys(PARSERLESS_CASES).length >= 4);
});

test('only the command line\'s own pair hands the build body its private choice; every other pair calls it as before', async () => {
  const seen = [];
  const body = async (...args) => { seen.push(args.length === 8 ? args[7] : `${args.length} arguments`); return { ok: true }; };
  const composition = { portsOf: nodeWriterPorts, defaults: nodeWriterDefaults };
  await entriesOver(body, composition).runSdkBuild({}, {});
  await entriesOver(body, composition, { pageCheck: 'other' }).runSdkBuild({}, {});
  await entriesOver(body, composition, { pageCheck: 'streaming' }).runSdkBuild({}, {});
  assert.deepStrictEqual(seen, ['7 arguments', '7 arguments', 'streaming']);
  // A programmatic load of the command line's script is not the command line: it does not even ask for a token, so its builds take the
  // ambient pair.
  const host = require(path.join(PLUGIN, 'scripts', 'host', 'command-line-build.js'));
  const { ownBuildEntry } = host;
  const answers = [];
  host.ownBuildEntry = (entry) => { const token = ownBuildEntry(entry); answers.push(token); return token; };
  try {
    const script = require.resolve(path.join(PLUGIN, 'scripts', 'build-model-app.js'));
    delete require.cache[script];
    require(script);
  } finally {
    host.ownBuildEntry = ownBuildEntry;
  }
  assert.deepStrictEqual(answers, []);
  for (const candidate of [undefined, null, {}, Object.freeze(Object.create(null)), ownBuildEntry(module), ownBuildEntry(require.main)]) {
    assert.equal(host.isBuildEntryToken(candidate), false);
  }
});
