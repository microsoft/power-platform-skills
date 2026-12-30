'use strict';
// page.command - one command of the page command line: list the pages of the environment or of an app, download pages, write the
// TypeScript declarations of tables, place a page in an app's navigation, take it out, delete a page, or prepare the compiler refresh
// of a page. The command line's scripts/genpage.js, as an engine operation; add-to-app, remove-from-app and delete CHANGE the
// environment.
//
// Each command is the command line's, unchanged (engine/features/pages/page-commands.js runPageCommand): the input is the command's
// verb and its arguments as the command line hands them on (`types` takes its `detailLevel`). A command that edits an app's
// navigation (add-to-app, remove-from-app) runs under the app's pages lease and its managed write fence (environment.underLease), as
// the command line runs it. Its I/O is its ports, each method pinned once by the engine before run() and taken once by the command
// (takePorts): engine/contract/page-command-ports.js says what each is; the files port is needed only by the commands that read or
// write the maker's disk (download, types, prepare-compiler-refresh). A host that lacks one is refused CAPABILITY_UNAVAILABLE, naming
// it, before anything is read or sent. Under the hosted profile it is off (engine/profiles/hosting.json): the environment port is the
// page backend's SDK workspace on the local disk, and the files port the maker's disk.
//
// A success is what the command line prints. A malformed command is refused at admission (admit, below), before any port is read:
// INVALID_INPUT, outcome 'nothing'. Any other failure is OPERATION_FAILED carrying the printed failure (failureOf) as
// `details.outcome`, and what it left as the failure says it (its own `outcome`), else 'unknown'.
const { R } = require('../contract/result-schema.js');
const { PAGE_COMMAND_PORTS } = require('../contract/page-command-ports.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { runPageCommand, commandArgsProblems, failureOf } = lazyFunctions(() => require('../features/pages/page-commands.js'));

const VERBS = Object.freeze(Object.keys(PAGE_COMMAND_PORTS));
// The commands that write an app's navigation, each under the app's pages lease.
const LEASED = new Set(['add-to-app', 'remove-from-app']);
const ON_DISK = Object.freeze(VERBS.filter((verb) => PAGE_COMMAND_PORTS[verb].files));
const LEFT = new Set(['nothing', 'partial', 'unknown']);
// Every member some command takes, once each, in the order the contract names them.
const union = (capability) => [...new Set(VERBS.flatMap((verb) => PAGE_COMMAND_PORTS[verb][capability] || []))];
const CALLS = Object.freeze({
  environment: Object.freeze([...union('environment'), 'underLease']),
  files: Object.freeze(union('files')),
});

module.exports = {
  id: 'page.command',
  summary: 'Run one page command: list, download or describe pages, place a page in an app\'s navigation or take it out, delete a page, or prepare its compiler refresh.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [{ capability: 'files', when: `the verb is ${ON_DISK.join(', ')}`, applies: (input) => ON_DISK.includes(input.verb) }],
  calls: CALLS,
  services: [],
  conditionalServices: [],
  uses: ['failure', 'warn'],
  features: 'none',
  input: {
    type: 'object',
    required: ['verb', 'args'],
    properties: {
      verb: { type: 'string', enum: VERBS, description: 'the command' },
      args: { type: 'object', description: 'the command\'s arguments as the command line hands them on (scripts/genpage.js parseCommand); types takes its detail word, and the backend level detailLevel when given. Each command\'s are checked before anything is read, sent or leased (engine/features/pages/page-commands.js commandArgsProblems)' },
    },
  },
  // A command's arguments are checked before any port or hook is read: a malformed one is refused with nothing read, sent or leased,
  // and add-to-app / remove-from-app never run without the app whose lease and write fence hold them.
  admit(input) {
    const problems = commandArgsProblems(input.verb, input.args);
    if (!problems.length) return [];
    return {
      message: `${problems.map((p) => p.problem).join('; ')}. Nothing was read, written or sent.`,
      findings: problems.map((p) => ({ code: 'invalid', path: p.path })),
      details: { problems: problems.map((p) => p.problem) },
    };
  },
  async run({ input, ports, failure, CODES, warn }) {
    const { verb, args } = input;
    // The command is handed the pinned methods only, as arrows that look each up at call time (the forms engine-crossings allows).
    const environment = {
      enumerateEnv: () => ports.environment.enumerateEnv(),
      enumeratePages: (appId, options) => ports.environment.enumeratePages(appId, options),
      read: (pageId) => ports.environment.read(pageId),
      runtimeTypes: (dataSources, options) => ports.environment.runtimeTypes(dataSources, options),
      describe: (pageId) => ports.environment.describe(pageId),
      baseLanguage: () => ports.environment.baseLanguage(),
      placeInApp: (appId, plan) => ports.environment.placeInApp(appId, plan),
      removeFromApp: (appId, pageId, options) => ports.environment.removeFromApp(appId, pageId, options),
      delete: (pageId, options) => ports.environment.delete(pageId, options),
      compilerRefresh: (request) => ports.environment.compilerRefresh(request),
    };
    const files = ON_DISK.includes(verb) ? {
      resolve: (p) => ports.files.resolve(p),
      dirname: (p) => ports.files.dirname(p),
      join: (folder, name) => ports.files.join(folder, name),
      isThere: (p) => ports.files.isThere(p),
      outputFolder: (p, options) => ports.files.outputFolder(p, options),
      plainFileTarget: (p) => ports.files.plainFileTarget(p),
      sameFile: (a, b) => ports.files.sameFile(a, b),
      readBytes: (p) => ports.files.readBytes(p),
      readText: (p) => ports.files.readText(p),
      writeText: (p, text) => ports.files.writeText(p, text),
      removeFile: (p) => ports.files.removeFile(p),
    } : undefined;
    const command = () => runPageCommand(verb, args, { environment, warn, ...(files ? { files } : {}) });
    try {
      return await (LEASED.has(verb) ? ports.environment.underLease(args.appId, command) : command());
    } catch (error) {
      const printed = failureOf(error);
      return failure(CODES.OPERATION_FAILED, printed.error, { outcome: LEFT.has(printed.outcome) ? printed.outcome : 'unknown', details: { outcome: printed } });
    }
  },
  // The answer (result-schema.js), one shape for every command: the ids, names, folders, files and the backend's facts as present or not;
  // what a command did as engine values; the lists counted.
  result: R.object({
    ok: R.boolean,
    scope: R.engine(['environment', 'app']),
    layer: R.engine(['saved', 'published']),
    count: R.count,
    pages: R.counted,
    appId: R.presence,
    pageId: R.presence,
    outputDirectory: R.presence,
    outputFile: R.presence,
    dataSources: R.presence,
    detail: R.presence,
    bytes: R.count,
    added: R.boolean,
    alreadyPlaced: R.boolean,
    title: R.presence,
    appEdited: R.boolean,
    published: R.boolean,
    pendingPublish: R.presence,
    placementState: R.presence,
    pinnedViews: R.presence,
    languageCode: R.presence,
    deleted: R.presence,
    historyRemoved: R.presence,
    verified: R.presence,
    action: R.presence,
    warnings: R.counted,
  }),
};
