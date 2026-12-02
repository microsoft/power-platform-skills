'use strict';
// page.baseCheck — how a local page file stands against the page deployed and the base marker beside it (features/pages/base-check.js):
// { comparison: { marker, deployed, local }, deployedSha256, localSha256, contentSame, lines?, deployedText?, deployedCopyPath?,
// downloadError? }. Read-only: it is handed the read and path methods of the files port only, so it cannot write; the deployed copy
// for review (`deployedText` at `deployedCopyPath`) is written by its caller (scripts/genpage-base.js check). Its ports:
//   files        resolve, join, dirname, basename, lstat, readText — the local file and its marker;
//   environment  pageRead(pageId) — the deployed page's text; the command line binds its page backend's `read`.
// A host that binds neither, or one without one of those methods, is refused CAPABILITY_UNAVAILABLE naming the port before any read.
// A local file that is not a plain readable file is INVALID_INPUT naming `file`, and nothing else is read. A deployed page that cannot be
// read is not a failure: the comparison is made without it and `downloadError` says why (the caller reports it, with the comparison).
//
// Local only: the file and its marker are the maker's working tree, which a hosted run does not have (the marker is a sibling dotfile
// committed with the page), so the hosting profile has it off.
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { checkPageBase } = lazyFunctions(() => require('../features/pages/base-check.js'));

const FILE_METHODS = ['resolve', 'join', 'dirname', 'basename', 'lstat', 'readText'];

module.exports = {
  id: 'page.baseCheck',
  summary: 'Compare a local page file with the page deployed and the base marker recorded beside the file.',
  mutates: false,
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  calls: { environment: ['pageRead'], files: FILE_METHODS },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['pageId', 'appId', 'file'],
    properties: {
      pageId: { type: 'string', description: 'the deployed page (uxagentproject id) the file is a copy of' },
      appId: { type: 'string', description: 'the app the page is updated through' },
      file: { type: 'string', description: 'the local page file, as the caller named it (its marker is beside it)' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    // The input shape checks types only; a blank field names nothing to read, so it is refused here before any read, naming the field.
    // The command line refuses each with its own words (`--<flag> is required`) before it runs this.
    const blank = ['pageId', 'appId', 'file'].filter((field) => !input[field].trim());
    if (blank.length) {
      return failure(CODES.INVALID_INPUT, `${blank.join(' and ')} ${blank.length === 1 ? 'is' : 'are'} blank. Nothing was read.`, {
        details: { field: blank[0] }, safe: { findings: blank.map((field) => ({ code: 'invalid', path: [field] })) },
      });
    }
    // Only the read and path methods are handed on, each a direct call so the checker can see every port this operation reaches:
    // nothing it runs can reach a write.
    const files = {
      resolve: (...args) => ports.files.resolve(...args),
      join: (...args) => ports.files.join(...args),
      dirname: (...args) => ports.files.dirname(...args),
      basename: (...args) => ports.files.basename(...args),
      lstat: (...args) => ports.files.lstat(...args),
      readText: (...args) => ports.files.readText(...args),
    };
    const answer = await checkPageBase({ files, pageRead: (pageId) => ports.environment.pageRead(pageId) }, { pageId: input.pageId, appId: input.appId, file: input.file });
    if (answer.unreadable !== undefined) {
      return failure(CODES.INVALID_INPUT, answer.unreadable, { details: { field: 'file' }, safe: { findings: [{ code: 'invalid', path: ['file'] }] } });
    }
    return answer;
  },
  // The comparison's words and the counts are the engine's; the hashes, the page's text, the paths and the backend's reason are of the
  // maker's files and the environment, so a safe answer marks them present and hands none out.
  result: R.object({
    comparison: R.object({
      marker: R.engine(['absent', 'other-page', 'present']),
      deployed: R.engine(['unknown', 'unchanged', 'changed']),
      local: R.engine(['no-base', 'unchanged', 'changed']),
    }),
    deployedSha256: R.presence,
    localSha256: R.presence,
    contentSame: R.boolean,
    lines: R.object({ added: R.count, removed: R.count }),
    deployedText: R.presence,
    deployedCopyPath: R.presence,
    downloadError: R.presence,
  }),
};
