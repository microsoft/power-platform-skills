'use strict';
// What the spec states about things that are there, and the environment has otherwise: buttons, views and forms that are switched off, who a form is
// offered to, the addresses of links, quick create, and the required level and the permissions of a column. Each is a WARNING on a passed check and
// changes no verdict: a colleague may have changed it on purpose. The text says what differs and what, if anything, a build does about it.
//
// It asks nothing: it judges what the verify command's reader kept of its reads (`seen`, setting-reads.js), after the pass. What the spec does not state is
// not mentioned, and neither is a thing that is not there, which its own check has failed. What an answer leaves open is listed as not compared.
//
// "The next build sets it back" is said only of what its writer writes: which columns, which of their settings and which buttons those are is asked of the
// rules the writers themselves go by (contract/column-types.js, features/commands/commands-by-entity.js).

const { quickCreateEnabledFor } = require('../contract/app-spec.js');
const { liveNavEntries } = require('../features/app/sitemap-pages.js');
const { specSubAreas, specSubAreaTargetKey } = require('../features/app/sitemap-merge.js');
const { commandsByEntity, callsScript, childrenMade } = require('../features/commands/commands-by-entity.js');
const { columnsWithLevel, requiredLevelOf, buildableColumns, statedPermissions } = require('../contract/column-types.js');
const { isManagedEntity } = require('../contract/command-reconcile.js');
const { readXmlElements } = require('../codec/strict-xml.js');

const lc = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const guid = (value) => lc(value).replace(/[{}]/g, '');
const SETS_BACK = 'the next build sets it back';
const list = (names) => names.map((name) => `'${name}'`).join(', ');

// What one pass keeps.
//   columns, bars, quickCreate   by table: { rows }, { rows }, { on }, each { why } where its settings could not be read
//   viewStates, formStates       by id: { active }, the row's own number, or { why }
//   views, forms                 each { entity, name, id, xml?, form? }; roles: persona name -> its role's row; sitemap: the app's navigation XML
const createSeen = () => ({ columns: new Map(), bars: new Map(), quickCreate: new Map(), viewStates: new Map(), formStates: new Map(), views: [], forms: [], roles: new Map(), sitemap: undefined });

// Each button with a script that a build makes of the spec, those of a flyout included.
const buttonsOf = (commands) => commands.flatMap((c) => [...(callsScript(c) ? [c] : []), ...buttonsOf(childrenMade(c) || [])]);
const buttons = (n) => `${n} button${n === 1 ? '' : 's'}`;

// A button is known by the function it calls, and the script file that has it: its caption can be renamed or translated. So a function that fewer buttons
// call than the spec has is missing one. Which one is known only where the spec has a single button for it; otherwise the numbers are said and none is named.
// `OnClickEventJavaScriptWebResourceId` is the script file's row; a row without it says nothing about the file.
function buttonWarnings(spec, seen, warn, open) {
  for (const [entity, commands] of Object.entries(commandsByEntity(spec))) {
    const bar = seen.bars.get(entity);
    const wanted = buttonsOf(commands);
    if (!bar || !wanted.length || (bar.rows && !bar.rows.length)) continue;
    const { rows, why } = bar;
    if (why || rows.some((row) => row.type === undefined || row.onclickeventjavascriptfunctionname === undefined)) { open(`command-button:${entity}`, why || 'its buttons could not be read in full'); continue; }
    const does = isManagedEntity(commands) ? 'a build adds a button with a key that it has not made yet, and stops on one that was taken away' : 'a build does not change a command bar that is there: add or correct the button in Power Apps';
    const fileOf = (row) => row.OnClickEventJavaScriptWebResourceId && row.OnClickEventJavaScriptWebResourceId.name;
    const calling = (c) => rows.filter((row) => row.onclickeventjavascriptfunctionname === c.function);
    const fromFile = (c) => calling(c).filter((row) => !fileOf(row) || lc(fileOf(row)) === lc(c.library));
    const script = (c) => JSON.stringify([c.function, lc(c.library)]);
    for (const key of new Set(wanted.map(script))) {
      const asked = wanted.filter((c) => script(c) === key);
      const [c] = asked;
      const has = fromFile(c).length;
      if (has >= asked.length) continue;
      // Where others call a function of this name from another file, the file is named.
      const from = calling(c).length > has ? ` from ${c.library}` : '';
      if (asked.length > 1) {
        warn('command-button', `${entity}.${c.function}`, `${has ? buttons(has) : 'no button'} of the command bar ${has > 1 ? 'call' : 'calls'} it${from}, and the App Spec has ${buttons(asked.length)}; ${does}`);
        continue;
      }
      // The button with this caption, where there is exactly one and no other button of the spec is meant by it.
      const label = typeof c.label === 'string' ? c.label : null;
      const alike = label === null ? [] : rows.filter((row) => row.onclickeventjavascriptfunctionname && lc(row.buttonlabeltext) === lc(label));
      const other = alike.length === 1 && !wanted.some((w) => w.function === alike[0].onclickeventjavascriptfunctionname) ? alike[0].onclickeventjavascriptfunctionname : null;
      const [elsewhere] = calling(c).filter((row) => !wanted.some((w) => w.function === c.function && lc(w.library) === lc(fileOf(row)))).map(fileOf);
      warn('command-button', `${entity}.${label === null ? c.function : label}`, elsewhere ? `the button that calls ${c.function} takes it from ${elsewhere}, and the App Spec from ${c.library}; ${does}`
        : other ? `it calls ${other}, and the App Spec has ${c.function}; ${does}` : `no button calls ${c.function}${from}; ${does}`);
    }
  }
}

// savedquery statecode 0 and systemform formactivationstate 1 are the active ones.
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/savedquery
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
function activeWarnings(seen, warn, open) {
  for (const { kind, what, rows, states, on } of [{ kind: 'view-active', what: 'view', rows: seen.views, states: seen.viewStates, on: 0 }, { kind: 'form-active', what: 'form', rows: seen.forms, states: seen.formStates, on: 1 }]) {
    for (const { entity, name, id } of rows) {
      const { active, why } = states.get(guid(id)) || {};
      if (active === on || (active === undefined && !why)) continue;
      if (!Number.isInteger(active)) open(`${kind}:${entity}.${name}`, why || 'whether it is active could not be read');
      else warn(kind, `${entity}.${name}`, `the ${what} is switched off, so users are not offered it; a build does not switch it on: do so in Power Apps`);
    }
  }
}

// Who a form is offered to, from the element the build writes it to, e.g.
//   <form>...<DisplayConditions Order="0" FallbackForm="true"><Role Id="{1111...}" /></DisplayConditions></form>     these roles
//   <form>...<DisplayConditions FallbackForm="true"><Everyone /></DisplayConditions></form>, or no such element      every role
// An XML boolean is true, false, 1 or 0 (https://www.w3.org/TR/xmlschema-2/#boolean); what else `FallbackForm` may hold says neither.
const XML_BOOLEAN = { true: true, 1: true, false: false, 0: false };
function offeredTo(xml) {
  const read = readXmlElements(xml, (name) => name === 'DisplayConditions' || name === 'Role' || name === 'Everyone');
  if (!read.ok) return null;
  const [conditions] = read.elements.filter((e) => e.name === 'DisplayConditions' && e.path === 'form');
  const inside = read.elements.filter((e) => e.path === 'form/DisplayConditions');
  return { everyone: !conditions || inside.some((e) => e.name === 'Everyone'), roles: new Set(inside.filter((e) => e.name === 'Role').map((e) => guid(e.attrs.Id))), fallback: conditions ? conditions.attrs.FallbackForm : undefined };
}
function roleWarnings(seen, warn, open) {
  for (const { entity, name, xml, form } of seen.forms) {
    const asked = form.securityRoles;
    if (!asked || typeof xml !== 'string') continue;
    const at = `${entity}.${name}`;
    const offered = offeredTo(xml);
    if (!offered) { open(`form-roles:${at}`, 'its form XML could not be read as one document'); continue; }
    const said = [];
    if (asked.everyone === true) {
      if (!offered.everyone) said.push('the form is offered to some roles only, and the App Spec offers it to everyone');
    } else if (offered.everyone) said.push(`the form is offered to everyone, and the App Spec offers it to ${list(asked.personas || [])}`);
    else {
      // A role the pass did not find has failed its own check.
      const without = (asked.personas || []).filter((p) => { const role = seen.roles.get(lc(p).trim()); return role && role.roleid && !offered.roles.has(guid(role.roleid)); });
      if (without.length) said.push(`the form does not list the role${without.length > 1 ? 's' : ''} ${list(without)}`);
    }
    if (asked.fallbackForm !== undefined && offered.fallback !== undefined) {
      const fallback = Object.hasOwn(XML_BOOLEAN, lc(offered.fallback)) ? XML_BOOLEAN[lc(offered.fallback)] : null;
      if (fallback === null) open(`form-roles:${at}`, 'whether it is the fallback form could not be read');
      else if (fallback !== asked.fallbackForm) said.push(`the form is ${asked.fallbackForm ? 'not ' : ''}the fallback form, which users get when none of their roles has a form of its own`);
    }
    if (said.length) warn('form-roles', at, `${said.join('; ')}; ${SETS_BACK}`);
  }
}

// A link is known by its address, as the build finds it in the navigation (sitemap-merge.js).
function linkWarnings(spec, seen, warn, open) {
  const links = specSubAreas(spec).filter((s) => !s.entity && !s.dashboard && !s.page && s.url);
  if (!links.length || !seen.sitemap) return;
  const live = liveNavEntries(seen.sitemap);
  if (!live) { open('subarea-link:the navigation', 'it could not be read as one document'); return; }
  for (const s of links) {
    const key = specSubAreaTargetKey(s);
    if (key && !live.has(key)) warn('subarea-link', typeof s.title === 'string' ? s.title : s.url, `no entry of the navigation leads to ${s.url}; the next build puts it in. Where that takes another entry out, the build stops first and writes nothing until it is run with --allow-destructive, and what else it would set back waits with it`);
  }
}

const LEVELS = { ApplicationRequired: 'required', Recommended: 'recommended', None: 'not required' };
const ALLOWS = { isValidForCreate: 'create', isValidForRead: 'read', isValidForUpdate: 'update' };
function tableWarnings(spec, seen, warn, open) {
  for (const table of spec.entities || []) {
    const entity = lc(table.schemaName);
    if (quickCreateEnabledFor(spec, table) && seen.quickCreate.has(entity)) {
      const { on, why } = seen.quickCreate.get(entity);
      if (on === false) warn('quick-create', table.schemaName, 'quick create is off for this table, and the App Spec has it on; the next build switches it on');
      else if (on !== true) open(`quick-create:${table.schemaName}`, why || 'whether it is on could not be read');
    }
    const { rows: columns = [], why } = seen.columns.get(entity) || {};
    if (why && (columnsWithLevel(table).length || buildableColumns(table).some((c) => Object.keys(statedPermissions(c)).length))) open(`column-settings:${table.schemaName}`, why);
    const live = new Map(columns.map((c) => [lc(c.logicalName), c]));
    // The column as it is there, unless no build can change it: a Customer column (the SDK refuses any change to one), and one a solution has locked.
    const changeable = (c) => { const row = live.get(lc(c.schemaName)); return row && c.type !== 'Customer' && row.customizable !== false ? row : null; };
    for (const c of columnsWithLevel(table)) {
      const row = changeable(c);
      // Not for a value an older spec may hold and no level is (`"true"`): validation says what to do about that.
      if (!row || (typeof c.required !== 'boolean' && c.required !== 'recommended')) continue;
      const at = `${table.schemaName}.${c.schemaName}`;
      const level = row.requiredLevel && row.requiredLevel.Value;
      if (typeof level !== 'string') open(`column-required:${at}`, 'its required level could not be read');
      // A level the platform holds (SystemRequired), or a solution does (CanBeChanged false), is not a maker's and no build changes it.
      else if (LEVELS[level] && level !== requiredLevelOf(c) && row.requiredLevel.CanBeChanged !== false) warn('column-required', at, `it is ${LEVELS[level]}, and the App Spec has ${LEVELS[requiredLevelOf(c)]}; ${SETS_BACK}`);
    }
    for (const c of buildableColumns(table)) {
      const row = c.schemaName && changeable(c);
      if (!row) continue;
      const at = `${table.schemaName}.${c.schemaName}`;
      const off = [];
      for (const [flag, stated] of Object.entries(statedPermissions(c))) {
        const verb = ALLOWS[flag];
        if (typeof row[flag] !== 'boolean') open(`column-allowed:${at}`, `whether ${verb} is allowed could not be read`);
        else if (row[flag] !== stated) off.push(row[flag] ? `${verb} is allowed, and the App Spec does not allow it` : `${verb} is not allowed, and the App Spec allows it`);
      }
      if (!off.length) continue;
      if (typeof row.customizable !== 'boolean') open(`column-allowed:${at}`, 'whether a build may change the column could not be read');
      else warn('column-allowed', at, `${off.join('; ')}; ${SETS_BACK}`);
    }
  }
}

/**
 * The warnings and the lines not compared, over what one pass has read: { checks, unverified }.
 * @param {object} spec @param {object} seen createSeen(), filled
 */
function settingChecks(spec, seen) {
  const checks = [];
  const unverified = [];
  const warn = (kind, name, warning) => checks.push({ kind, name, present: true, detail: '', warning });
  const open = (what, why) => unverified.push(`${what} (not compared: ${why})`);
  buttonWarnings(spec, seen, warn, open);
  activeWarnings(seen, warn, open);
  roleWarnings(seen, warn, open);
  linkWarnings(spec, seen, warn, open);
  tableWarnings(spec, seen, warn, open);
  return { checks, unverified };
}

module.exports = { createSeen, guid, settingChecks };
