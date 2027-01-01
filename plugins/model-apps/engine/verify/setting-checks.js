'use strict';
// What the spec states about things that are there, and the environment has otherwise: buttons, views and forms that are switched off, who a form is
// offered to, the addresses of links, quick create, and the required level and the permissions of a column. Each is a WARNING on a passed check and
// changes no verdict: a colleague may have changed it on purpose. The text says what differs and what, if anything, a build does about it.
//
// It asks nothing: it judges what the pass has read for its other checks (`seen`), after the pass. What the spec does not state is not mentioned, and
// neither is a thing that is not there, which its own check has failed. What an answer leaves open is listed as not compared; a reader that was not
// asked for it (an older one, a test's) leaves the member out, and then nothing is said.
//
// Inside a build only what a build leaves as it is is said (buttons, views and forms switched off). The rest that build has just set, and a read right
// after a publish can still be the old one.

const { quickCreateEnabledFor } = require('../contract/app-spec.js');
const { liveNavEntries } = require('../features/app/sitemap-pages.js');
const { specSubAreas, specSubAreaTargetKey } = require('../features/app/sitemap-merge.js');
const { commandsByEntity } = require('../features/commands/commands-by-entity.js');
const { isManagedEntity } = require('../contract/command-reconcile.js');
const { readXmlElements } = require('../codec/strict-xml.js');

const lc = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const guid = (value) => lc(value).replace(/[{}]/g, '');
const SETS_BACK = 'the next build sets it back';
const list = (names) => names.map((name) => `'${name}'`).join(', ');

// What one pass has read, kept as it is answered (verify-spec.js hands it to the families as `ctx.seen`).
//   columns, bars, quickCreate   by table: its columns, its command rows (an array, or `true` where the reader only says that there are some), its flag
//   views, forms                 each { entity, name, active, xml?, form? }; `active` is the row's own number
//   roles                        persona name -> its role's row; sitemap: the app's navigation XML
const createSeen = () => ({ columns: new Map(), bars: new Map(), quickCreate: new Map(), views: [], forms: [], roles: new Map(), sitemap: undefined });

// Each button with a script of the spec, flyout children included.
const buttonsOf = (commands) => commands.flatMap((c) => [...(c && c.library && c.function ? [c] : []), ...buttonsOf((c && Array.isArray(c.children) && c.children) || [])]);

// A button is known by the function it calls: its caption can be renamed or translated. So a function that fewer buttons call than the spec has is
// missing one, and the caption only says what that button does now.
function buttonWarnings(spec, seen, warn, open) {
  for (const [entity, commands] of Object.entries(commandsByEntity(spec))) {
    const rows = seen.bars.get(entity);
    if (!Array.isArray(rows)) continue;
    const wanted = buttonsOf(commands);
    if (wanted.length && rows.some((row) => !row || row.type === undefined || row.onclickeventjavascriptfunctionname === undefined)) { open(`command-button:${entity}`, 'its buttons could not be read in full'); continue; }
    const does = isManagedEntity(commands) ? 'a build adds a button with a key that it has not made yet, and stops on one that was taken away' : 'a build does not change a command bar that is there: add or correct the button in Power Apps';
    for (const fn of new Set(wanted.map((c) => c.function))) {
      const asked = wanted.filter((c) => c.function === fn);
      const calls = rows.filter((row) => row.onclickeventjavascriptfunctionname === fn).length;
      if (calls >= asked.length) continue;
      for (const c of asked.slice(calls)) {
        const other = rows.find((row) => row.onclickeventjavascriptfunctionname && row.onclickeventjavascriptfunctionname !== fn && lc(row.buttonlabeltext) === lc(typeof c.label === 'string' ? c.label : ''));
        const label = typeof c.label === 'string' ? c.label : fn;
        warn('command-button', `${entity}.${label}`, other ? `it calls ${other.onclickeventjavascriptfunctionname}, and the App Spec has ${fn}; ${does}` : `no button calls ${fn}; ${does}`);
      }
    }
  }
}

// savedquery statecode 0 and systemform formactivationstate 1 are the active ones.
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/savedquery
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
function activeWarnings(seen, warn, open) {
  for (const { kind, what, rows, on } of [{ kind: 'view-active', what: 'view', rows: seen.views, on: 0 }, { kind: 'form-active', what: 'form', rows: seen.forms, on: 1 }]) {
    for (const { entity, name, active } of rows) {
      if (active === undefined || active === on) continue;
      if (active === null || !Number.isInteger(active)) open(`${kind}:${entity}.${name}`, 'whether it is active could not be read');
      else warn(kind, `${entity}.${name}`, `the ${what} is switched off, so users are not offered it; a build does not switch it on: do so in Power Apps`);
    }
  }
}

// Who a form is offered to, from the element the build writes it to, e.g.
//   <form>...<DisplayConditions Order="0" FallbackForm="true"><Role Id="{1111...}" /></DisplayConditions></form>     these roles
//   <form>...<DisplayConditions FallbackForm="true"><Everyone /></DisplayConditions></form>, or no such element      every role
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
      if (without.length) said.push(`users with the role ${list(without)} are not offered the form`);
    }
    if (asked.fallbackForm !== undefined && offered.fallback !== undefined && (lc(offered.fallback) === 'true') !== asked.fallbackForm) said.push(`the form is ${asked.fallbackForm ? 'not ' : ''}the fallback for users without a role of their own form`);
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
    if (key && !live.has(key)) warn('subarea-link', typeof s.title === 'string' ? s.title : s.url, `no entry of the navigation leads to ${s.url}; the next build puts it in, and asks first where it takes another entry out`);
  }
}

const REQUIRED = { ApplicationRequired: 'required', Recommended: 'recommended', None: 'not required' };
// Not for a value an older spec may hold and no level is (`"true"`): validation says what to do about that.
const wantedLevel = (required) => ({ true: 'ApplicationRequired', false: 'None' }[typeof required === 'boolean' ? required : undefined] || (required === 'recommended' ? 'Recommended' : null));
function tableWarnings(spec, seen, warn, open) {
  for (const table of spec.entities || []) {
    const entity = lc(table.schemaName);
    if (quickCreateEnabledFor(spec, table) && seen.quickCreate.has(entity)) {
      const on = seen.quickCreate.get(entity);
      if (on === false) warn('quick-create', table.schemaName, 'quick create is off for this table, so its quick create form is not offered; the next build switches it on');
      else if (on !== true) open(`quick-create:${table.schemaName}`, 'whether it is on could not be read');
    }
    const live = new Map((seen.columns.get(entity) || []).filter((c) => c && typeof c === 'object').map((c) => [lc(c.logicalName), c]));
    for (const c of table.columns || []) {
      const row = live.get(lc(c && c.schemaName));
      if (!row || c.type === 'Customer') continue; // no definition of a Customer column can be changed (entity-provision.js)
      const at = `${table.schemaName}.${c.schemaName}`;
      // A level the platform holds (SystemRequired), or a solution does (CanBeChanged false), is not a maker's and no build changes it.
      if (wantedLevel(c.required) && row.requiredLevel !== undefined) {
        const level = row.requiredLevel && row.requiredLevel.Value;
        if (typeof level !== 'string') open(`column-required:${at}`, 'its required level could not be read');
        else if (REQUIRED[level] && level !== wantedLevel(c.required) && row.requiredLevel.CanBeChanged !== false) warn('column-required', at, `it is ${REQUIRED[level]}, and the App Spec has ${REQUIRED[wantedLevel(c.required)]}; ${SETS_BACK}`);
      }
      const off = [];
      for (const [flag, verb] of [['isValidForCreate', 'create'], ['isValidForRead', 'read'], ['isValidForUpdate', 'update']]) {
        if (c[flag] === undefined || row[flag] === undefined) continue;
        if (typeof row[flag] !== 'boolean') open(`column-allowed:${at}`, `whether ${verb} is allowed could not be read`);
        else if (row[flag] !== c[flag]) off.push(row[flag] ? `${verb} is allowed, and the App Spec does not allow it` : `${verb} is not allowed, and the App Spec allows it`);
      }
      if (off.length) warn('column-allowed', at, `${off.join('; ')}; ${SETS_BACK}`);
    }
  }
}

/**
 * The warnings and the lines not compared, over what one pass has read: { checks, unverified }.
 * @param {object} spec @param {object} seen createSeen(), filled @param {{ insideBuild?: boolean }} opts
 */
function settingChecks(spec, seen, { insideBuild } = {}) {
  const checks = [];
  const unverified = [];
  const warn = (kind, name, warning) => checks.push({ kind, name, present: true, detail: '', warning });
  const open = (what, why) => unverified.push(`${what} (not compared: ${why})`);
  buttonWarnings(spec, seen, warn, open);
  activeWarnings(seen, warn, open);
  if (!insideBuild) {
    roleWarnings(seen, warn, open);
    linkWarnings(spec, seen, warn, open);
    tableWarnings(spec, seen, warn, open);
  }
  return { checks, unverified };
}

module.exports = { createSeen, settingChecks };
