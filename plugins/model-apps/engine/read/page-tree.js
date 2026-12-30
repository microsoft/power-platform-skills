'use strict';
// The page tree a download reads back: <pagesRoot>/<pageId>/{page.tsx, config.json, prompt.txt}, read into pages[] entries
// (parsePageTree) through the file reads and path rules it is handed, so a tree on disk and one held in memory (memoryPageSink,
// readModelApp's default sink) are read alike; and what the pages' connector and Custom API bindings come to (pageBindingsReport).
const { PAGE_MODEL_RE } = require('../contract/app-spec.js');
const { PAGE_BINDINGS, pageBindingsProblem, statableBindings, bindingProblemText } = require('../contract/page-bindings.js');
const { getReviewedDataverseOperation } = require('../contract/dataverse-operations.js');
const { compareText } = require('../contract/compare-text.js');
const { comparePages } = require('./download-basics.js');
const { UTF8_MODES, decodeUtf8, encodeUtf8 } = require('../support/utf8.js');

// Read the page tree a download writes (<pagesRoot>/<pageId>/{page.tsx,config.json,prompt.txt}) into
// pages[] entries with codeFile paths relative to `outDir`. The same layout is what scripts/genpage.js download writes (both through
// host/genpage-sdk.js `pageFolderFiles`) and what an earlier release's `pac model genpage download` wrote, so a folder downloaded by either is read the same way.
//
// `unreadable` collects pages whose config.json EXISTS but could not be parsed. That distinction is
// load-bearing: a MISSING config is genuinely optional, but a present-and-unparseable one means the
// page's `dataSources` are unknown - and defaulting them to `[]` writes a spec that rebuilds the
// page with NO table bindings while its source still queries the table. Silent, and only visible
// once the rebuilt page returns nothing.
//
// `unkeptModels` collects pages whose model id the App Spec cannot hold (`PAGE_MODEL_RE`): written into
// the spec it would fail validation and block a rebuild, so it is left out and reported instead.
//
// `unkeptBindings` collects the pages whose config.json holds a list of connector or Custom API bindings the spec cannot state: { pageId, field, reason }. The list is not a list, or an entry is not an object
// (`pageBindingsProblem`), or an entry holds anything a spec does not state (see the projection below). `reason` names the place and the vetted property, never a value or an unrecognized key. `parseUrl` judges a dataset URL: the read's own (its `services`), or the command line's.
//
// The tree is read through what it is handed, so a tree on disk and one held in memory (memoryPageSink) are read alike: `fsImpl` ({ existsSync,
// readdirSync, statSync, readFileSync }) and `paths` ({ join, relative }; node's path for a tree on disk, which is what makes a page's codeFile the
// one a download always wrote). The download reads one on disk through parseDownloadedPages (download-model-app.js), which hands in node's.
function parsePageTree(pagesRoot, outDir, nameById, unreadable, unkeptModels, unkeptBindings, fsImpl, parseUrl, paths) {
  const pages = [];
  if (!fsImpl.existsSync(pagesRoot)) return pages;
  // Read in the pages' own order (comparePages), not the directory's: `readdirSync` lists in the file system's order, which is
  // not the same on every machine, and this loop decides the order of `pages[]` in the spec and of the unreadable-config and
  // unkept-model reports. It decides no page key: assignPageKeys mints in the order of the pages' ids, whatever order it is given.
  const nameOf = (entry) => (nameById && nameById.get(String(entry).toLowerCase())) || entry;
  const entries = fsImpl.readdirSync(pagesRoot)
    .map((entry) => ({ pageId: entry, name: nameOf(entry) }))
    .sort(comparePages)
    .map((page) => page.pageId);
  for (const entry of entries) {
    const dir = paths.join(pagesRoot, entry);
    if (!fsImpl.statSync(dir).isDirectory()) continue;
    const tsx = paths.join(dir, 'page.tsx');
    if (!fsImpl.existsSync(tsx)) continue;
    let config = {};
    const configPath = paths.join(dir, 'config.json');
    // Read DIRECTLY and let ENOENT - and ONLY ENOENT - mean "absent, therefore optional".
    // `existsSync` returns false for a file that exists but cannot be OPENED (permissions/ACL), which
    // made an unreadable config indistinguishable from a missing one: the page was emitted with no
    // bindings and never recorded as unreadable, so it slipped past the --allow-lossy-download gate
    // this very function exists to feed.
    try {
      // MEASURED: the config.json an earlier release's `pac model genpage download` wrote starts `ef bb bf` (this release's downloads write none - the SDK keeps the stored
      // text - but a folder downloaded then is still read). Node's
      // 'utf8' decode keeps that BOM as U+FEFF, and JSON.parse REJECTS a leading U+FEFF - so a
      // perfectly valid downloaded config threw, the old catch substituted `{}`, and the page's
      // table bindings vanished from the emitted spec. A BOM is an encoding marker, not content.
      config = JSON.parse(fsImpl.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('config.json is not a JSON object');
      if (Object.prototype.hasOwnProperty.call(config, 'dataSources')) {
        if (!Array.isArray(config.dataSources)) throw new Error('config.json dataSources is present but is not an array');
        const bad = config.dataSources.find((value) => typeof value !== 'string' || !value.trim());
        if (bad !== undefined) throw new Error('config.json dataSources must be an array of non-empty table logical names');
      }
    } catch (e) {
      // A folder of a staged download's staging found replaced by a link is not a page's config that cannot be read: it stops the
      // download (generatedFolders).
      if (e && e.code === 'UNSAFE_OUTPUT') throw e;
      config = {};
      // Present but unreadable - report it rather than inventing empty metadata. A genuinely absent
      // config is optional by contract and is NOT reported.
      if (!(e && e.code === 'ENOENT') && unreadable) {
        unreadable.push({ pageId: entry, reason: e && e.message ? e.message : String(e) });
      }
    }
    // A MISSING prompt.txt is an OMISSION, not an empty prompt. Emitting '' made every downloaded
    // page lacking that optional file look like an explicitly blank prompt, which the build's
    // blank-provenance guard then refuses - aborting the rebuild of a perfectly good downloaded app.
    // A file that EXISTS but is blank or unreadable stays explicit, so it still fails closed.
    let prompt;
    try {
      prompt = fsImpl.readFileSync(paths.join(dir, 'prompt.txt'), 'utf8').replace(/^\uFEFF/, '');
    } catch (e) {
      if (e && e.code === 'UNSAFE_OUTPUT') throw e;
      prompt = (e && e.code === 'ENOENT') ? undefined : '';
    }
    // The model that generated the page, as config.json records it. It has to come back with the page:
    // a rebuild that re-uploads a page without its model must not lose the one the page was generated with (an
    // upload through `pac` (what an earlier release used) stored whatever `--model` it was sent, so one without it wiped the id to "" - live-measured).
    // Only an id the spec can hold is carried (see above).
    const recordedModel = typeof config.model === 'string' ? config.model.trim() : '';
    const model = PAGE_MODEL_RE.test(recordedModel) ? recordedModel : undefined;
    if (recordedModel && !model && Array.isArray(unkeptModels)) unkeptModels.push({ pageId: entry, model: recordedModel });
    // The page's connector and Custom API bindings, written into the spec only when the spec can state them WHOLE (page-bindings.js has the threat model and every sink): each key one of the properties the
    // references document, each value of a conservative shape known to be safe. A binding can carry anything - a connection id, a credential written into a connectors.json (genpage-upload.js takes any JSON
    // array) as a value, a key or part of a URL, a property a later runtime adds - and the spec is what is committed and shared, so a list with any such thing in any entry is left out of the spec WHOLE and
    // recorded in `unkeptBindings`, with the place and the vetted property's name only. Nothing is projected out of it: an entry stated without its identity, or without a property it holds, would make a rebuild
    // REPLACE the page's entry with less (mergeBindings matches entries by identity), while a list the spec leaves out is one a rebuild does not send, so the page keeps it as it is - no write, no publish. It
    // stays, too, in the page folder's own config.json, which this does not rewrite.
    // A list that has an entry is carried; an empty one is not, as it says what a page with none already says. `null` is the page's way of holding none (the backend reads it as "not given"), so there is nothing to report.
    // A list left out is reported and not a gate - a page whose list is left out keeps it when it is rebuilt into this environment, which is what a rebuild did before the spec could state bindings - whereas the
    // page's data sources, which a rebuild replaces, are (above).
    const bindings = {};
    for (const kind of Object.keys(PAGE_BINDINGS)) {
      if (!Object.prototype.hasOwnProperty.call(config, kind) || config[kind] === null) continue;
      const problem = pageBindingsProblem(kind, config[kind]);
      if (problem) {
        if (Array.isArray(unkeptBindings)) unkeptBindings.push({ pageId: entry, field: kind, reason: problem });
        continue;
      }
      if (!config[kind].length) continue;
      const projected = statableBindings(kind, config[kind], parseUrl);
      if (projected.problem) {
        if (Array.isArray(unkeptBindings)) unkeptBindings.push({ pageId: entry, field: kind, reason: bindingProblemText(kind, projected.problem.entry, projected.problem) });
        continue;
      }
      bindings[kind] = projected.stated;
    }
    pages.push({
      pageId: entry,
      name: nameOf(entry),
      dataSources: Object.prototype.hasOwnProperty.call(config, 'dataSources') ? config.dataSources : [],
      ...(model ? { model } : {}),
      ...bindings,
      prompt,
      codeFile: paths.relative(outDir, tsx).replace(/\\/g, '/'),
    });
  }
  return pages;
}

// The names a page's bindings go by - `PAGE_BINDINGS` says which property of an entry names it - each once, in code-unit order (compareText). An entry with no name (a page can hold one; the validator warns of it)
// is listed as `(no <property>)`, so a page that holds a binding never reads as one that holds none.
function bindingNames(list, identity) {
  const names = (Array.isArray(list) ? list : []).map((entry) => (entry && typeof entry[identity] === 'string' && entry[identity].trim() ? entry[identity].trim() : `(no ${identity})`));
  return [...new Set(names)].sort(compareText);
}

// What the connector and Custom API bindings of the pages a download read come to, and what a rebuild into ANOTHER environment still cannot bring:
//   { pages: [{ key, name, connectorBindings?: [name...], actionBindings?: [name...] }], notCarried?: [{ key, name, field, reason }], neededInTarget: { connectionReferences?, customApis?, dataverseOperations?, serviceResources? }, note }
// or null when no page holds a binding or lost one. `pages` are the pages whose bindings are in the spec, in the order the spec lists its pages, each with the names its bindings go by (identifiers: a list is
// in the spec only when every value in it has a safe shape, page-bindings.js); `notCarried` the lists a page holds that the spec cannot state (`unkept`, from parseDownloadedPages), each with the place and the
// vetted property that kept it out, never a value - a rebuild into this environment leaves those as they are, and a rebuild into another does not carry them.
//
// The spec carries the binding LISTS: they are plain text in the page's config.json, so a rebuild writes them in any environment. It carries nothing of what they name, and a rebuild makes none of it:
//   - a connector binding names a CONNECTION REFERENCE by its logical name. The reference is a Dataverse row that points at a connection, and a connection holds a user's sign-in, so it stays in the environment
//     that made it; the page resolves the reference by name, which is how the page itself can travel (https://learn.microsoft.com/power-apps/maker/data-platform/create-connection-reference);
//   - a Custom API binding names a Custom API by its unique name. A Custom API is a solution component, not an App Spec item (https://learn.microsoft.com/power-apps/developer/data-platform/custom-api);
//   - a binding whose name is EXACTLY WhoAmI or RetrieveVersion names a reviewed built-in Dataverse operation (engine/contract/dataverse-operations.js), not a Custom API: it is a message the platform defines, so there
//     is nothing to deploy, and `dataverseOperations` names it apart from `customApis` - a legacy or contradictory entry too (a parameter map does not make the name a Custom API). The binding is carried
//     as the page holds it, not repaired, and nothing says the operation is available in another environment, its player or to its users: that is not certified. Any other spelling is a Custom API name;
//   - what a connector binding points at inside the service - `dataset`, `tables`: a SharePoint site and its list ids, say - is written as the page holds it, and means something in another environment only if the same
//     resources are there. `serviceResources` names the connection references whose bindings carry one.
function pageBindingsReport(pages, unkept) {
  const held = [];
  const references = new Set();
  const apis = new Set();
  const builtIns = new Set();
  const service = new Set();
  const nonEmpty = (list) => Array.isArray(list) && list.length > 0;
  for (const page of pages || []) {
    if (!nonEmpty(page.connectorBindings) && !nonEmpty(page.actionBindings)) continue;
    const entry = { key: page.key, name: page.name };
    if (nonEmpty(page.connectorBindings)) {
      entry.connectorBindings = bindingNames(page.connectorBindings, PAGE_BINDINGS.connectorBindings);
      for (const binding of page.connectorBindings) {
        const name = binding && typeof binding.logicalName === 'string' ? binding.logicalName.trim() : '';
        if (!name) continue;
        references.add(name);
        if (binding.dataset || nonEmpty(binding.tables)) service.add(name);
      }
    }
    if (nonEmpty(page.actionBindings)) {
      entry.actionBindings = bindingNames(page.actionBindings, PAGE_BINDINGS.actionBindings);
      for (const binding of page.actionBindings) {
        const name = binding && typeof binding.name === 'string' ? binding.name.trim() : '';
        // The exact name, as the catalogue matches it (`whoami` is a Custom API name).
        if (binding && getReviewedDataverseOperation(binding.name)) builtIns.add(binding.name);
        else if (name) apis.add(name);
      }
    }
    held.push(entry);
  }
  const byId = new Map((pages || []).map((p) => [String(p.pageId).toLowerCase(), p]));
  const notCarried = (unkept || []).map((u) => {
    const page = byId.get(String(u.pageId).toLowerCase()) || {};
    return { key: page.key, name: page.name === undefined ? u.pageId : page.name, field: u.field, reason: u.reason };
  }).sort((a, b) => compareText(a.name, b.name) || compareText(a.field, b.field));
  if (!held.length && !notCarried.length) return null;
  const sorted = (set) => [...set].sort(compareText);
  return {
    pages: held,
    ...(notCarried.length ? { notCarried } : {}),
    neededInTarget: {
      ...(references.size ? { connectionReferences: sorted(references) } : {}),
      ...(apis.size ? { customApis: sorted(apis) } : {}),
      ...(builtIns.size ? { dataverseOperations: sorted(builtIns) } : {}),
      ...(service.size ? { serviceResources: sorted(service) } : {}),
    },
    note: 'The spec states these bindings, so a rebuild writes them onto each page in any environment. A rebuild cannot create what they name \u2014 the connection references and the connections behind them, the Custom APIs, and the '
      + 'service resources a connector binding points at \u2014 so each must already exist in the environment you rebuild into. A rebuild reads them there before it writes a page: it stops, before writing anything, at a connection '
      + 'reference that is for another connector, and says by name each reference and Custom API that is not there, a reference that has no connection, and an operation a custom connector there does not define.'
      + (builtIns.size ? ' The built-in Dataverse operations (dataverseOperations) are not solution components and there is nothing to make for them: their bindings are preserved as the page holds them, not repaired, '
        + 'and whether an environment, its page player and the signed-in user can call them, or whether a binding matches the reviewed contract, is not certified.' : ''),
  };
}

// Render `pageBindingsReport` as the operator-facing text on stderr, kept apart from the computation (as notRoundTrippedWarning is) so the wording is testable without a download. The scripts it names are
// the ones that make each missing piece in the target environment.
function pageBindingsNote(report) {
  if (!report) return '';
  const lines = [];
  const needed = report.neededInTarget || {};
  const list = (names) => names.join(', ');
  if (report.pages.length) {
    lines.push(
      `NOTE: ${report.pages.length} page(s) hold connector or Custom API bindings, and the spec states them (pages[].connectorBindings, pages[].actionBindings), so a rebuild writes them back onto the page \u2014 here or in another environment.`,
      '  Rebuilding into THIS environment keeps them working. Rebuilding into a DIFFERENT environment writes them, but cannot bring what they name, which has to be there first:',
    );
    if (needed.connectionReferences) {
      lines.push(`    - connection reference(s) ${list(needed.connectionReferences)}, and the connection each one goes through (a connection holds a user's sign-in, so it stays where it was made): create the reference there with create-connection-reference.js, or move it with a solution (add-page-to-solution.js --connection-refs, then solution-settings.js for the connection ids)`);
    }
    if (needed.customApis) {
      lines.push(`    - Custom API(s) ${list(needed.customApis)}: a Custom API is a solution component, not an App Spec item \u2014 deploy it there first (list-custom-apis.js lists what an environment has); one bound to a table needs that table there too`);
    }
    if (needed.dataverseOperations) {
      lines.push(`    - built-in Dataverse operation(s) ${list(needed.dataverseOperations)}: an operation the platform defines, not a solution component, so there is nothing to make for it \u2014 the binding is carried as the page holds it, not repaired, and whether that environment, its page player and the signed-in user can call it is not certified (a rebuild reads nothing for it)`);
    }
    if (needed.serviceResources) {
      lines.push(`    - what the connector bindings of ${list(needed.serviceResources)} point at inside the service (dataset, tables: a SharePoint site and list ids, for example) is written as it is here, and works there only if the same resources exist`);
    }
    lines.push('  Until they are, the page cannot use those bindings. A rebuild reads them in the environment it writes to: it stops, before writing anything, at a connection reference that is for another connector, and names each reference and Custom API that is not there, each reference that has no connection, and each operation a custom connector there does not define. The pages:');
    for (const page of report.pages) {
      const parts = [];
      if (page.connectorBindings) parts.push(`connectorBindings: ${list(page.connectorBindings)}`);
      if (page.actionBindings) parts.push(`actionBindings: ${list(page.actionBindings)}`);
      lines.push(`    ${page.name}${page.key ? ` [${page.key}]` : ''} \u2014 ${parts.join('; ')}`);
    }
  }
  if (report.notCarried && report.notCarried.length) {
    lines.push(
      `WARNING: ${report.notCarried.length} list(s) of connector or Custom API bindings are NOT in the spec, because the spec cannot state them as the page holds them: ${report.notCarried.map((n) => `${JSON.stringify(n.name)} (${n.reason})`).join('; ')}.`,
      '  Rebuilding into THIS environment leaves such a page\'s bindings as they are. Rebuilding into a DIFFERENT environment will not carry them \u2014 bind them there with /genpage (genpage-upload.js --connectors / --actions).',
      '  A spec states a binding only by the properties the references document, each with a value of a shape known to be safe, so a list holding anything else \u2014 a connection id, a credential, a property this plugin '
      + 'does not know \u2014 is left out whole (the values are never printed). It is still in the page folder\'s own config.json (pages/<page id>/config.json), which is the page as this environment holds it and is not '
      + 'rewritten: keep that folder out of version control, and do not share it, if a value there is a credential.',
    );
  }
  return `${lines.join('\n')}\n`;
}

// The page sink of a download that writes no page tree (readModelApp's default): the tree held in memory, read back as parseDownloadedPages
// reads one from disk, and answered whole as `sink.pages` ([{ pageId, files }], the shape a staged download publishes) once settled. Its
// paths are '/'-separated under one root (memoryPaths), on every platform: the tree is never on a disk, so no platform's path rules apply to
// it, and working out a page's codeFile never asks the process for its folder. A codeFile is relative to the root, as it is to <out> on disk.
// Each text is put through UTF-8 as a write and a read of it would put it (wellFormed).
const MEMORY_TREE_ROOT = '/memory/download';
const memoryPaths = {
  join: (...parts) => parts.join('/'),
  relative: (from, to) => (to.startsWith(`${from}/`) ? to.slice(from.length + 1) : to),
  dirname: (p) => p.slice(0, p.lastIndexOf('/')),
  basename: (p) => p.slice(p.lastIndexOf('/') + 1),
};
// What a text is once written as UTF-8 and read back: each lone surrogate (a half of a UTF-16 pair without its other half), which UTF-8 cannot
// encode, is read back as U+FFFD, as node's Buffer encodes and decodes it; every other text is itself.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const wellFormed = (text) => text.replace(LONE_SURROGATE, '\uFFFD');
const throughUtf8 = (text) => (typeof text === 'string' ? wellFormed(text) : text);
const missing = (p) => Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: 'ENOENT' });

// A page tree held in memory under MEMORY_TREE_ROOT, and the reads parsePageTree makes of it. `put(read, textOf)` adds each page's files
// as `textOf(key, text)` answers them (key: the page file's '/'-separated path under the root, 'pages/<pageId>/<file>').
function memoryTree() {
  const files = new Map();
  const dirs = new Set([MEMORY_TREE_ROOT]);
  const pagesRoot = memoryPaths.join(MEMORY_TREE_ROOT, 'pages');
  const memFs = {
    existsSync: (p) => files.has(p) || dirs.has(p),
    readdirSync: (p) => [...dirs, ...files.keys()].filter((q) => q !== p && memoryPaths.dirname(q) === p).map((q) => memoryPaths.basename(q)),
    statSync: (p) => {
      if (!files.has(p) && !dirs.has(p)) throw missing(p);
      return { isDirectory: () => dirs.has(p) };
    },
    readFileSync: (p) => {
      if (!files.has(p)) throw missing(p);
      return files.get(p);
    },
  };
  return {
    files,
    pagesRoot,
    memFs,
    put(read, textOf) {
      dirs.add(pagesRoot);
      for (const { pageId, files: own } of read.pages) {
        dirs.add(memoryPaths.join(pagesRoot, pageId));
        for (const name of Object.keys(own)) {
          const key = `pages/${pageId}/${name}`;
          files.set(memoryPaths.join(MEMORY_TREE_ROOT, key), textOf(key, own[name]));
        }
      }
    },
    parse(nameById, parseUrl) {
      const unreadableConfigs = [];
      const unkeptModels = [];
      const unkeptBindings = [];
      const pages = parsePageTree(pagesRoot, MEMORY_TREE_ROOT, nameById, unreadableConfigs, unkeptModels, unkeptBindings, memFs, parseUrl, memoryPaths);
      return { pages, unreadableConfigs, unkeptModels, unkeptBindings };
    },
  };
}

function memoryPageSink(parseUrl) {
  const { files, pagesRoot, memFs, put, parse } = memoryTree();
  let received = null;
  const sink = {
    pages: null,
    prepare() {},
    receive(read, nameById) {
      received = read;
      put(read, (key, text) => throughUtf8(text));
      return parse(nameById, parseUrl);
    },
    source: (codeFile) => memFs.readFileSync(memoryPaths.join(MEMORY_TREE_ROOT, codeFile)),
    replaceSource(codeFile, text) {
      files.set(memoryPaths.join(MEMORY_TREE_ROOT, codeFile), throughUtf8(text));
    },
    settle() {
      sink.pages = received.pages.map(({ pageId, files: own }) => ({
        pageId,
        files: Object.fromEntries(Object.keys(own).map((name) => [name, files.get(memoryPaths.join(pagesRoot, pageId, name))])),
      }));
    },
  };
  return sink;
}

// The page sink of a read that publishes through a staging session (engine/read/staging-publish.js's `{ write, read }`): each page
// file is staged under its key ('pages/<pageId>/<file>', which is also its codeFile), and the tree is then read back from the session
// and parsed - what the spec states of a page is what was staged, as a download states what it read back from its staging folder. A
// page's source is read from, and its reverse-resolved text written to, the session. Where the tree lands, and whether the maker's
// pages/ can be replaced, is the host's, at the commit: nothing here touches a folder, so `prepare` has nothing to refuse.
function stagingPageSink(staging, parseUrl) {
  const readBack = async (key) => {
    const bytes = await staging.read(key);
    if (bytes === null) throw missing(key);
    return decodeUtf8(bytes, UTF8_MODES.REPLACE);
  };
  const { put, parse } = memoryTree();
  return {
    async prepare() {},
    async receive(read, nameById) {
      const staged = new Map();
      for (const { pageId, files: own } of read.pages) {
        for (const [name, text] of Object.entries(own)) await staging.write(`pages/${pageId}/${name}`, encodeUtf8(text));
      }
      for (const { pageId, files: own } of read.pages) {
        for (const name of Object.keys(own)) staged.set(`pages/${pageId}/${name}`, await readBack(`pages/${pageId}/${name}`));
      }
      put(read, (key) => staged.get(key));
      return parse(nameById, parseUrl);
    },
    source: (codeFile) => readBack(codeFile),
    async replaceSource(codeFile, text) {
      await staging.write(codeFile, encodeUtf8(text));
    },
    async settle() {},
  };
}

module.exports = { parsePageTree, pageBindingsReport, pageBindingsNote, memoryPageSink, stagingPageSink };
