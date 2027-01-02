'use strict';
// The names a build would fail on, or would leave out of a new app, looked at in the App Spec before anything is written.
//
// A name Dataverse refuses for its length is refused only when it is sent. For the app that is after its tables, columns and icon are made
// (live-verified: HTTP 400 with code 0x80050135 and no words), so the spec check holds these names to the limits below.
//
// The limits are live-verified, because the definitions promise more than the service takes: `appmodule.uniquename` states MaxLength 100
// and takes 40, `solution.uniquename` states 65 and takes 50. A choice list can be made with up to 256 characters, but it is read by its
// name in the address of a request, and that fails from 226 on (HTTP 400 and an HTML page), so a build cannot use a longer one.
const { appUniqueName, APP_UNIQUE_NAME_MAX } = require('./app-unique-name.js');
const SOLUTION_UNIQUE_NAME_MAX = 50;
const CHOICE_LIST_NAME_MAX = 225;
// At most this many of one kind are named in a warning: a downloaded app can hold dozens of entries without a title.
const NAMED = 5;

const tooLong = (what, name, max) => `${what} '${name}' is ${name.length} characters long, and Dataverse takes at most ${max}`;

/**
 * The names of `spec` that are too long for a build, each in one text that says the name, its length, the limit and the way on. A name is
 * never shortened here: a later build finds the app by its unique name, so it is the author's to choose.
 */
function nameLengthProblems(spec) {
  const problems = [];
  const { solution, app } = spec;
  if (solution && typeof solution.uniqueName === 'string' && solution.uniqueName.length > SOLUTION_UNIQUE_NAME_MAX) {
    problems.push(`${tooLong('solution.uniqueName', solution.uniqueName, SOLUTION_UNIQUE_NAME_MAX)}. State a shorter one; solution.displayName can stay as it is.`);
  }
  if (app && (app.uniqueName || (app.name && solution && solution.publisherPrefix))) {
    const unique = appUniqueName(spec);
    if (unique.length > APP_UNIQUE_NAME_MAX) {
      problems.push(app.uniqueName
        ? `${tooLong('app.uniqueName', unique, APP_UNIQUE_NAME_MAX)}. State a shorter one; app.name can stay as it is.`
        : `${tooLong("the app's unique name", unique, APP_UNIQUE_NAME_MAX)}. It is made from solution.publisherPrefix and app.name. State a shorter app.uniqueName; `
          + "app.name can stay as it is. If this app is already there and you renamed it, state the unique name it has.");
    }
  }
  for (const list of Array.isArray(spec.globalChoices) ? spec.globalChoices : []) {
    if (list && typeof list.name === 'string' && list.name.length > CHOICE_LIST_NAME_MAX) {
      problems.push(`${tooLong('globalChoices[]: name', list.name, CHOICE_LIST_NAME_MAX)} where it is read by name, as a build does. State a shorter one; its displayName can stay as it is.`);
    }
  }
  return problems;
}

/**
 * One warning for each kind of navigation node the spec gives no name: a new app then shows the platform's own word for it (live-verified).
 * An app that is there keeps the name it has (features/app/sitemap-merge.js), so this never stops a build.
 */
function unnamedNavigation(spec) {
  const unnamed = { area: [], group: [], entry: [] };
  const nameless = (text) => text === undefined || text === null || text === '';
  const listOf = (value) => (Array.isArray(value) ? value : []);
  listOf(spec.appShell && spec.appShell.areas).forEach((area, a) => {
    if (!area) return;
    const where = nameless(area.label) ? `area #${a + 1}` : `area "${area.label}"`;
    if (nameless(area.label)) unnamed.area.push(`#${a + 1}`);
    listOf(area.groups).forEach((group, g) => {
      if (!group) return;
      if (nameless(group.label)) unnamed.group.push(`#${g + 1} in ${where}`);
      for (const entry of listOf(group.subAreas)) {
        if (entry && nameless(entry.title)) unnamed.entry.push(String(entry.entity || entry.dashboard || entry.page || entry.url || 'an entry without a target'));
      }
    });
  });
  const say = (nodes, one, many, key, shown) => (nodes.length ? [`appShell: ${nodes.length === 1 ? `${one} has` : `${nodes.length} ${many} have`} no ${key} (${nodes.slice(0, NAMED).join(', ')}`
    + `${nodes.length > NAMED ? ', ...' : ''}). A new app shows ${shown} there; an app that already exists keeps the name it has. Add a ${key} to choose the name.`] : []);
  return [
    ...say(unnamed.area, 'a navigation area', 'navigation areas', 'label', '"Unknown" and a number'),
    ...say(unnamed.group, 'a navigation group', 'navigation groups', 'label', '"New Group"'),
    ...say(unnamed.entry, 'a navigation entry', 'navigation entries', 'title', '"New Subarea"'),
  ];
}

module.exports = { nameLengthProblems, unnamedNavigation };
