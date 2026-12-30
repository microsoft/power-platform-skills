'use strict';
// The page commands of scripts/genpage.js - list, download, types, add-to-app, remove-from-app, delete and prepare-compiler-refresh - as
// rules over two ports (engine/contract/page-command-ports.js): `environment`, the page backend the command line made, and `files`,
// the maker's disk. Each command takes exactly its own members, once, before its first effect. What the command line keeps is its own:
// the arguments and their refusals, the backend's construction and removal, the app's pages lease and write fence (local files of the
// app's workspace), and the printing.
const { takePorts } = require('../../support/required-ports.js');
const { encodeUtf8, utf8ByteLength } = require('../../support/utf8.js');
const { unescapePacName, pageFolderFiles } = require('./page-folder.js');
const { PAGE_COMMAND_PORTS } = require('../../contract/page-command-ports.js');
const { GUID_RE } = require('../../contract/operation-inputs.js');

const scriptError = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

const byName = (a, b) => {
  const [x, y] = [String(a.name).toLowerCase(), String(b.name).toLowerCase()];
  return x < y ? -1 : x > y ? 1 : a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0;
};

// A page name as the page was GIVEN it. pac stored every `"` of a name as `\"` (in the page's row and in a navigation title it wrote), the pages it created exist on every environment that used an earlier release,
// and every other reader of a stored name - the build, teardown, the download of an app - reads it back, so a name shown as stored would not be the name those use for the same page (the "look for the page
// before creating it again" step compares names), and an entry titled with it would show the backslashes to the app's users. A name that is not text (a page with none) is left as it is. Only what a page's
// ROW holds goes through this: a title the user typed is theirs, and a navigation entry's title is shown as the navigation holds it.
const shownName = (name) => (typeof name === 'string' ? unescapePacName(name) : name);

async function list({ appId, includeUnpublished }, ports) {
  const { environment: genpage } = takePorts('list', ports, PAGE_COMMAND_PORTS.list);
  if (!appId) {
    const environment = await genpage.enumerateEnv();
    if (!environment.ok) throw scriptError(environment.code || 'GENPAGE_LIST_FAILED', environment.error);
    const pages = environment.pages.map(({ pageId, name }) => ({ pageId, name: shownName(name) })).sort(byName);
    return { ok: true, scope: 'environment', count: pages.length, pages };
  }
  const navigation = await genpage.enumeratePages(appId, { includeUnpublished });
  if (!navigation.ok) {
    throw scriptError(navigation.code || 'GENPAGE_APP_UNREADABLE', `${navigation.error}${includeUnpublished ? '' : " (--include-unpublished reads the app's saved navigation instead)"}`, { appId });
  }
  // A navigation entry says the TITLE the maker gave it, which is not what the page is called, so the pages' own names come from the environment's list.
  const environment = await genpage.enumerateEnv();
  if (!environment.ok) throw scriptError(environment.code || 'GENPAGE_LIST_FAILED', environment.error, { appId });
  const names = new Map(environment.pages.map(({ pageId, name }) => [pageId.toLowerCase(), shownName(name)]));
  const pages = navigation.pages.map(({ pageId, name: title }) => {
    const known = names.has(pageId.toLowerCase());
    return {
      pageId,
      name: known ? names.get(pageId.toLowerCase()) : null,
      ...(typeof title === 'string' && title ? { title } : {}),
      ...(known ? {} : { exists: false }),
    };
  });
  return { ok: true, scope: 'app', appId, layer: includeUnpublished ? 'saved' : 'published', count: pages.length, pages };
}

async function download({ pageIds, outputDirectory, appId }, ports) {
  const { environment: genpage, files: disk } = takePorts('download', ports, PAGE_COMMAND_PORTS.download);
  if (appId) {
    const navigation = await genpage.enumeratePages(appId, { includeUnpublished: true });
    if (!navigation.ok) throw scriptError(navigation.code || 'GENPAGE_APP_UNREADABLE', navigation.error, { appId });
    const named = new Set(navigation.pages.map((p) => String(p.pageId).toLowerCase()));
    const outside = pageIds.filter((id) => !named.has(id));
    if (outside.length) {
      throw scriptError('GENPAGE_NOT_IN_APP', `${outside.length === 1 ? 'page' : 'pages'} ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} not in the navigation of app ${appId}, so nothing was downloaded. Use the id of the app the page belongs to, or leave --app-id out to download a page by its id alone.`, { appId, pageIds: outside });
    }
  }
  // Every page is read before a file is written: a page that cannot be read - not there, held as raw files - leaves the folder as it was.
  const read = [];
  const failed = [];
  for (const id of pageIds) {
    try {
      read.push({ id, page: await genpage.read(id) });
    } catch (error) {
      failed.push({ pageId: id, code: error && typeof error.code === 'string' ? error.code : undefined, error: String((error && error.message) || error) });
    }
  }
  if (failed.length) {
    const codes = [...new Set(failed.map((f) => f.code).filter(Boolean))];
    throw scriptError(codes.length === 1 ? codes[0] : 'GENPAGE_READ_FAILED', `nothing was downloaded: ${failed.map((f) => `page ${f.pageId}: ${f.error}`).join('; ')}`, { failed });
  }

  const root = disk.outputFolder(outputDirectory, { create: true });
  const plans = read.map(({ id, page }) => ({ id, page, directory: disk.join(root, id), files: pageFolderFiles(page) }));
  // A link planted in the output folder is refused for every page before the first file is written, so a refusal on the last page does not leave the others half done. (writeFileSafe
  // refuses one at write time too, which is what holds against a link that appears meanwhile.) `prompt.txt` is the one file a page may not have: it is checked all the same, since an earlier
  // download's copy of it is removed when this page has none.
  for (const { directory, files } of plans) {
    if (disk.isThere(directory)) disk.outputFolder(directory);
    for (const name of new Set([...Object.keys(files), 'prompt.txt'])) disk.plainFileTarget(disk.join(directory, name));
  }
  const pages = plans.map(({ id, page, directory, files }) => {
    const real = disk.outputFolder(directory, { create: true });
    const replaced = [];
    for (const [name, text] of Object.entries(files)) {
      const target = disk.join(real, name);
      const before = disk.readBytes(target);
      if (before !== null && !sameBytes(before, encodeUtf8(text))) replaced.push(name);
      disk.writeText(target, text);
    }
    // A page with no prompt has no prompt.txt, which a rebuild reads as "no prompt supplied": one an earlier download left would be read as this page's.
    const removedPrompt = !('prompt.txt' in files) && disk.removeFile(disk.join(real, 'prompt.txt'));
    return { pageId: id, name: shownName(page.name), directory: real, files: Object.keys(files), ...(replaced.length ? { replaced } : {}), ...(removedPrompt ? { removed: ['prompt.txt'] } : {}) };
  });
  return { ok: true, outputDirectory: root, pages };
}

async function types({ dataSources, outputFile, detail, detailLevel }, ports) {
  const { environment: genpage, files } = takePorts('types', ports, PAGE_COMMAND_PORTS.types);
  const target = files.resolve(outputFile);
  const parent = files.dirname(target);
  // The name is checked before the environment is asked for anything: a link or a directory at it, or a linked folder, is refused whatever the types would have been.
  files.plainFileTarget(target);
  if (files.isThere(parent)) files.outputFolder(parent);
  // The command line names the backend's level itself (`detailLevel`); another caller gives the word, and the level is the word's.
  const text = await genpage.runtimeTypes(dataSources, { detail: detailLevel === undefined ? DETAIL_LEVELS[detail] : detailLevel });
  files.outputFolder(parent, { create: true });
  const written = files.writeText(target, text);
  return { ok: true, outputFile: written, dataSources, detail, bytes: utf8ByteLength(text) };
}

// What finishes an app publish that may have taken effect (`publish-owed`): the command again, which reads what the published app holds before it publishes it. For a page that was in the
// navigation already only its views were saved, and it is --views-only that reads those.
const owedAgain = (views) => (views ? 'Then run it again with --views-only added (and no --title): it reads which views the published app holds first, and publishes the app only when one is missing.'
  : 'Then run the same command again: it reads what the published app holds first, and publishes the app only when something is missing.');

// `viewsOnly` (--views-only) pins the default views of the page's tables and leaves the navigation as it is, as an upload that names an app and asks for no
// placement does: no page is placed, so no title and no language is needed. A pin an earlier run saved and did not publish is published. When no view gets
// into the app and none is waiting to be published, the command fails and publishes nothing.
async function addToApp({ appId, pageId, title, publish, viewsOnly }, ports) {
  const { environment: genpage } = takePorts('add-to-app', ports, PAGE_COMMAND_PORTS['add-to-app']);
  const draft = publish === false;
  // The page first: one that is not there is refused before anything about the app is read.
  const page = await genpage.describe(pageId);
  const languageCode = viewsOnly ? undefined : await genpage.baseLanguage();
  // The entry is titled with the name the page was given unless the caller typed a title, which is used exactly as typed.
  const entryTitle = title !== undefined ? title : shownName(page.name);
  let placed;
  try {
    placed = await genpage.placeInApp(appId, {
      pages: viewsOnly ? [] : [{ pageId, title: entryTitle }],
      dataSources: page.dataSources || [],
      ...(viewsOnly ? { viewsOnly: true } : { languageCode }),
      // A draft saves and publishes nothing, so it cannot finish a placement an earlier run saved and never published (that IS a publish): the backend
      // refuses the two together, and a draft asks only for the save.
      ...(draft ? { publish: false } : { finishIfUnpublished: true }),
      ...(viewsOnly && !draft && typeof ports.warn === 'function' ? {
        publishApp: (send) => {
          // Advisory only: reporting cannot stop the publish.
          try { ports.warn(`Publishing app ${appId} for --views-only also publishes every other change saved in the app. Use --draft to save the views without publishing.`); } catch { /* keep publishing */ }
          return send();
        },
      } : {}),
    });
  } catch (error) {
    if (error && error.code === 'publish-owed') error.message += ` ${owedAgain(error.savedViewsOnly === true && !viewsOnly)}`;
    throw error;
  }
  const warnings = [...(placed.warnings || [])];
  // A page the SDK holds as raw files has no configuration to read its tables from: nothing is said to be pinned for it, and the gap is said.
  if (page.dataSources === null) warnings.push(`page ${pageId} is held as raw files, so the tables it reads are not known and no view was pinned for it`);
  if (title !== undefined && placed.alreadyPlaced.length) warnings.push("the page was already in the app's navigation, so --title was not applied: an entry that is there is left as it is");
  const added = placed.added.length > 0;
  return {
    ok: true,
    appId,
    pageId,
    ...(viewsOnly ? { viewsOnly: true } : {}),
    added,
    // Asked for the views alone, the navigation was not looked at for the page.
    ...(viewsOnly ? {} : { alreadyPlaced: placed.alreadyPlaced.length > 0 }),
    ...(added ? { title: entryTitle } : {}),
    appEdited: placed.appEdited === true,
    // A published placement is proven or it fails (a publish that failed is a failure, above), so an edit or a proof means published. A draft published
    // nothing: what it saved and what runs are said apart, as the backend observed them - never inferred from `appEdited`. (`published` is the negated switch, not a
    // literal: a literal false there is how a script that creates a draft APP reads to sdk-opt-ins.test.js, and this creates none.)
    ...(draft
      ? { published: !draft, pendingPublish: placed.pendingPublish === undefined ? null : placed.pendingPublish, placementState: placed.placementState }
      : { published: placed.appEdited === true || placed.provedPublished !== undefined || placed.viewsPublished === true }),
    pinnedViews: placed.pinnedViews,
    dataSources: page.dataSources || [],
    ...(viewsOnly ? {} : { languageCode }),
    ...(warnings.length ? { warnings } : {}),
  };
}

async function removeFromApp({ appId, pageId, allowEmpty, publish }, ports) {
  const { environment: genpage } = takePorts('remove-from-app', ports, PAGE_COMMAND_PORTS['remove-from-app']);
  // A draft's answer carries `published` (false), `pendingPublish`, `placementState` and `liveState` (what the published navigation was read to say), and goes out as it is.
  let removal;
  try {
    removal = await genpage.removeFromApp(appId, pageId, { allowEmpty, ...(publish === false ? { publish: false } : {}) });
  } catch (error) {
    if (error && error.code === 'publish-owed') error.message += ' Then run the same command again: it reads the published navigation first, and publishes the app only when that still names the page.';
    throw error;
  }
  const { warnings, ...rest } = removal;
  return { ok: true, appId, pageId, ...rest, ...(warnings && warnings.length ? { warnings } : {}) };
}

async function deletePage({ pageId, allowDestructive }, ports) {
  const { environment: genpage } = takePorts('delete', ports, PAGE_COMMAND_PORTS.delete);
  // The backend deletes only when told `allowDestructive: true`, and otherwise refuses - after the reads that decide the delete - saying what it would remove.
  const { warnings, pageId: id, name, fileRows, conversationMessages, historyRemoved, verified } = await genpage.delete(pageId, { allowDestructive });
  return { ok: true, deleted: { pageId: id, name: shownName(name), fileRows, conversationMessages }, historyRemoved, verified, ...(warnings && warnings.length ? { warnings } : {}) };
}

async function prepareRefresh({ pageId, file, expectedBaseSha256, outputFile }, ports) {
  const { environment, files } = takePorts('prepare-compiler-refresh', ports, PAGE_COMMAND_PORTS['prepare-compiler-refresh']);
  let target = null;
  const source = files.resolve(file);
  // The reviewed source is the base of the change, so the proposal is never written over it - under ANY of its names (host/safe-fs.js sameFile: a case alias, a short name,
  // a linked folder, a hard link, or a --file that links to the output). parseCommand already refused the same spelling; this asks the file system. Asked before the
  // environment is, and again just before the write, when the output may have been made since.
  const refuseIfSource = () => {
    let same;
    try {
      same = files.sameFile(target, source);
    } catch (error) {
      throw Object.assign(error, { pageId, outcome: 'nothing' });
    }
    if (same) {
      throw scriptError('UNSAFE_OUTPUT', `--output-file ${target} is the same file as --file ${source} (another name of it: a different case, a short name, a link or a linked folder): write the proposal beside the reviewed source, never over it. Nothing was changed.`, { pageId, outcome: 'nothing' });
    }
  };
  // The output name is checked before the environment is asked, as `types` checks its own: a link, a folder or a linked folder is refused whatever the proposal would have been.
  if (outputFile !== undefined) {
    target = files.resolve(outputFile);
    refuseIfSource();
    files.plainFileTarget(target);
    if (files.isThere(files.dirname(target))) files.outputFolder(files.dirname(target));
  }
  let localSource;
  try {
    // utf8 keeps a byte order mark as U+FEFF: the page holds its text exactly (download writes it so), so a BOM the page has is compared, not dropped.
    localSource = files.readText(source);
  } catch (error) {
    throw scriptError('COMPILER_REFRESH_SOURCE_UNREADABLE', `--file ${source} could not be read (${error.code || error.message}): download the page first. Nothing was changed.`, { pageId, outcome: 'nothing' });
  }
  // The vendored compiler parses the source: the CLI takes no compiler of its own, and only syntax is checked (host/compiler-refresh.js).
  const prepared = await environment.compilerRefresh({ pageId, localSource, ...(expectedBaseSha256 !== undefined ? { expectedBaseSha256 } : {}) });
  const answer = { ok: true, ...prepared };
  if (prepared.action === 'refresh' && target) {
    files.outputFolder(files.dirname(target), { create: true });
    refuseIfSource();
    answer.outputFile = files.writeText(target, prepared.proposedSource);
  }
  return answer;
}

// What a failure prints besides its message and code: whatever the backend or the verb knows about what it did, so a caller can go on from it (the page's id to look for, whether anything was
// written, the apps a delete was refused for, what a delete that was not confirmed would have removed).
const FAILURE_FIELDS = ['pageId', 'appId', 'outcome', 'apps', 'unreadableApps', 'saved', 'pageIds', 'failed', 'fileRows', 'conversationMessages', 'table', 'baseSha256', 'parseErrors'];

function failureOf(error) {
  const code = error && typeof error.code === 'string' && error.code ? error.code : undefined;
  const known = {};
  for (const key of FAILURE_FIELDS) if (error && error[key] !== undefined) known[key] = error[key];
  return { ok: false, error: String((error && error.message) || error), ...(code ? { code } : {}), ...known };
}

// The `--detail` words of `types` and the backend's names for them: the command hands the backend the name (`detailLevel`). The command
// line keeps its own copy of these (scripts/genpage.js DETAILS), as it always had it.
const DETAIL_LEVELS = Object.freeze({ none: 'None', colors: 'ColorsDefaultsConstraints', descriptions: 'ColorsDefaultsConstraintsDescriptions' });

// What each command's arguments are, as scripts/genpage.js parseCommand hands them on: each member required or optional, and its kind
// ('text', a non-empty string; 'texts', a non-empty list of them; 'id', a GUID; 'ids', a non-empty list of distinct GUIDs; 'switch', a
// boolean; or the list of the values it may be). A caller other than the command line is held to the same shape before anything is
// read, sent or leased: add-to-app and remove-from-app name the app whose lease and write fence they run under, and without one there is
// nothing to hold them to. Every app and page id is held to the command line's GUID contract (parseCommand's idOf), so a blank or
// malformed id is refused here, never reaching the fence, the backend or the lease.
const ARGS = Object.freeze({
  list: { appId: ['id'], includeUnpublished: ['switch'] },
  download: { pageIds: ['ids', 'required'], outputDirectory: ['text', 'required'], appId: ['id'] },
  types: { dataSources: ['texts', 'required'], outputFile: ['text', 'required'], detail: [Object.keys(DETAIL_LEVELS), 'required'], detailLevel: [Object.values(DETAIL_LEVELS)] },
  'add-to-app': { appId: ['id', 'required'], pageId: ['id', 'required'], title: ['text'], publish: ['switch'], viewsOnly: ['switch'], appDir: ['text'] },
  'remove-from-app': { appId: ['id', 'required'], pageId: ['id', 'required'], allowEmpty: ['switch'], publish: ['switch'], appDir: ['text'] },
  delete: { pageId: ['id', 'required'], allowDestructive: ['switch'] },
  'prepare-compiler-refresh': { pageId: ['id', 'required'], file: ['text', 'required'], expectedBaseSha256: ['text'], outputFile: ['text'] },
});
const isText = (value) => typeof value === 'string' && value !== '';
const FITS = {
  text: isText,
  texts: (value) => Array.isArray(value) && value.length > 0 && value.every(isText),
  switch: (value) => typeof value === 'boolean',
};
const WHAT = { text: 'a non-empty string', texts: 'a non-empty list of non-empty strings', switch: 'a boolean', id: 'a GUID', ids: 'a non-empty list of GUIDs' };
const blank = (value) => typeof value === 'string' && value.trim() === '';
// The command line's own refusal of an id that is not one (scripts/genpage.js idOf), naming the argument rather than the flag.
const notAnId = (name, value) => `args.${name} '${value}' is not an id: expected a GUID such as 0f8fad5b-d9cb-469f-a165-70867728950e`;

// The problems of one id-bearing argument, `value` present: a blank one is missing, as an empty `--app-id` is to the command line.
function idProblems(verb, name, kind, required, value) {
  const at = ['args', name];
  if (kind === 'id') {
    if (blank(value)) return [{ path: at, problem: required ? `args.${name} is required for ${verb}` : `args.${name} is blank: give a GUID or leave it out` }];
    if (typeof value !== 'string') return [{ path: at, problem: `args.${name} must be ${WHAT.id}` }];
    return GUID_RE.test(value) ? [] : [{ path: at, problem: notAnId(name, value) }];
  }
  if (!Array.isArray(value) || !value.length) return [{ path: at, problem: `args.${name} must be ${WHAT.ids}` }];
  const problems = [];
  value.forEach((id, i) => {
    if (typeof id !== 'string' || blank(id)) problems.push({ path: at, problem: `args.${name}[${i}] must be ${WHAT.id}` });
    else if (!GUID_RE.test(id)) problems.push({ path: at, problem: notAnId(`${name}[${i}]`, id) });
  });
  if (!problems.length && new Set(value.map((id) => id.toLowerCase())).size !== value.length) problems.push({ path: at, problem: `args.${name} names a page more than once` });
  return problems;
}

// Every way `args` is not the arguments of `verb` (a known command), each as { path, problem }; empty when they are.
function commandArgsProblems(verb, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return [{ path: ['args'], problem: 'args must be an object' }];
  const shape = ARGS[verb];
  const problems = [];
  for (const [name, [kind, required]] of Object.entries(shape)) {
    const value = args[name];
    if (value === undefined) {
      if (required) problems.push({ path: ['args', name], problem: `args.${name} is required for ${verb}` });
      continue;
    }
    if (kind === 'id' || kind === 'ids') {
      problems.push(...idProblems(verb, name, kind, required, value));
      continue;
    }
    const fits = Array.isArray(kind) ? kind.includes(value) : FITS[kind](value);
    if (!fits) {
      const what = Array.isArray(kind) ? `one of ${kind.join(', ')}` : WHAT[kind];
      problems.push({ path: ['args', name], problem: `args.${name} must be ${what}` });
    }
  }
  if (args.viewsOnly === true && args.title !== undefined) problems.push({ path: ['args', 'title'], problem: 'args.title names a navigation entry, and viewsOnly writes none' });
  for (const name of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(shape, name)) problems.push({ path: ['args', name], problem: `args.${name} is not an argument of ${verb} (known: ${Object.keys(shape).join(', ')})` });
  }
  return problems;
}

const RUN = { list, download, types, 'add-to-app': addToApp, 'remove-from-app': removeFromApp, delete: deletePage, 'prepare-compiler-refresh': prepareRefresh };

// One command, by its verb, over the ports: what it answers, or what it throws.
function runPageCommand(verb, args, ports) {
  return RUN[verb](args, ports);
}

module.exports = { runPageCommand, commandArgsProblems, failureOf, shownName, DETAIL_LEVELS };
