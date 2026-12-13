'use strict';
// The app a native read is bound to: the host's selection, beside the ports in its invocation (native-views.js), never request data.
//
//   app: { uniqueName, appId? }   uniqueName  the app the host opened its staging for - the deployed baseline it writes names it
//                                             (engine/ports/staging.js: "the app the host was opened for");
//                                 appId       optional, the app's id (a GUID) when the host knows it.
//
// The request's `app` (an id, a unique name or a display name) is what the read resolves; the selection is what the host will
// record the read as. The two must name one app, or a maker's folder could hold one app's spec beside a baseline that names
// another. So the read binds what it resolves to the selection AS SOON AS each part is known - the id right after the app is
// resolved, the unique name as soon as a lookup has it - and a part that names another app refuses the run (`bind` answers false,
// and keeps answering false). A part a lookup did not have (no row, an empty name: a draft app's published projection) is ABSENT,
// not another app: it binds nothing and refuses nothing, so the saved layer's name can still be read and bound. The id is the
// authority; the unique name first read for it binds, and a later answer naming another unique name for the same app is refused
// like any other mismatch (app-read.js reports it as APP_IDENTITY_CHANGED). The engine, not the operation, holds the publication to it: a publication is committed only once
// the unique name (and the id, when the host named one) matched (`bound`), so an operation that never binds cannot publish.
//
// Unique names and ids compare case-insensitively, as Dataverse matches them (`uniquename eq '...'` finds the app in any case).

const { RECORD_LIMITS } = require('../contract/page-ownership-names.js');

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SELECTION_KEYS = Object.freeze(['uniqueName', 'appId']);
// A Dataverse unique name is far shorter; the bound only keeps a host's mistake from being carried through the run.
const MAX_UNIQUE_NAME = 256;

/**
 * The host's selection as engine data, or null when it is missing or misshapen: a plain object of own data properties, only
 * `uniqueName` (a non-empty string) and an optional `appId` (a GUID). Nothing inherited, no getter is called.
 * @param {unknown} value
 * @returns {Readonly<{ uniqueName: string, appId?: string }> | null}
 */
function admitSelection(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const read = {};
  try {
    for (const key of Reflect.ownKeys(value)) {
      if (!SELECTION_KEYS.includes(key)) return null;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'string') return null;
      read[key] = descriptor.value;
    }
  } catch {
    return null;
  }
  if (typeof read.uniqueName !== 'string' || read.uniqueName.trim() === '' || read.uniqueName.length > MAX_UNIQUE_NAME) return null;
  if ('appId' in read && !GUID.test(read.appId)) return null;
  return Object.freeze({ uniqueName: read.uniqueName, ...('appId' in read ? { appId: read.appId } : {}) });
}

const same = (found, selected) => typeof found === 'string' && found.toLowerCase() === selected.toLowerCase();

// What a native operation's selection rule (native-views.js NATIVE_RUNS `selection`) makes of the host's `app` (`given`, as handed):
//   'invocation'  the run is bound to the app the host's invocation selects: { selection }, or { missing: true } when it is missing
//                 or misshapen (native-views.js refuses it as the capability 'selection');
//   'none'        the operation takes no selection - it reads no app, or names the app in its own input (`namedOf()`: the unique
//                 name its input names, or null; asked only when an app was handed): { selection: null }. An `app` handed to it is
//                 never silently ignored: one that is misshapen, or names another app than its input does (or any, when its input
//                 names none), is { invalid } - INVALID_INPUT at admission, nothing read.
// Any other rule is the engine's defect.
const SELECTION_RULES = Object.freeze(['invocation', 'none']);
function selectionByRule(rule, given, namedOf) {
  if (!SELECTION_RULES.includes(rule)) throw new TypeError(`a native run's selection is one of ${SELECTION_RULES.join(', ')}`);
  if (rule === 'invocation') {
    const selection = admitSelection(given);
    return selection ? { selection } : { missing: true };
  }
  if (given === undefined) return { selection: null };
  const handed = admitSelection(given);
  if (handed === null) return { invalid: 'the host selected an app this operation cannot read (it takes no selection, and the one handed is misshapen)' };
  if (!same(namedOf(), handed.uniqueName)) return { invalid: 'the host selected another app than the one this operation\'s input names (it takes no selection, and never ignores one)' };
  return { selection: null };
}

/**
 * One run's binding to an admitted selection (see the header).
 * @param {{ uniqueName: string, appId?: string }} selection
 * @returns {{ bind: (found: { appId?: unknown, uniqueName?: unknown }) => boolean, bound: () => boolean }}
 */
function createAppBinding(selection) {
  const state = { refused: false, uniqueName: false, appId: selection.appId === undefined };
  const named = (found, key) => found !== null && typeof found === 'object' && Object.prototype.hasOwnProperty.call(found, key)
    && typeof found[key] === 'string' && found[key].trim() !== '';
  function bind(found) {
    if (state.refused) return false;
    if (named(found, 'appId') && selection.appId !== undefined) {
      if (same(found.appId, selection.appId)) state.appId = true;
      else state.refused = true;
    }
    if (named(found, 'uniqueName')) {
      if (same(found.uniqueName, selection.uniqueName)) state.uniqueName = true;
      else state.refused = true;
    }
    return !state.refused;
  }
  return Object.freeze({ bind, bound: () => !state.refused && state.uniqueName && state.appId });
}

/**
 * A publish that commits only a read bound to its selection; else it throws APP_NOT_BOUND and the port is never called.
 * @param {{ bound: () => boolean }} binding
 * @param {() => Promise<object>} publish
 */
function boundPublish(binding, publish) {
  return () => {
    if (!binding.bound()) {
      throw Object.assign(new Error('the read was not bound to the app the host opened it for, so it is not published'), { code: 'APP_NOT_BOUND' });
    }
    return publish();
  };
}

// WHAT ELSE A LOCAL HOST ALONE MAY HAND A NATIVE RUN beside its ports and its selection (../native-views.js, the invocation's
// `recordLimits`, `recordFolder` and `managed`), each read once as own data and refused from a hosting host.
// An own data property's value, or undefined: no getter, no trap, nothing inherited.
function own(value, key) {
  if (value === null || typeof value !== 'object') return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}

// The bounds of the run's records listing (contract/page-ownership-names.js RECORD_LIMITS): a hosted runtime's own, always; a LOCAL
// host may hand its composition's, the four of them as positive whole numbers, which the records view admits a listing by and the
// reader words a refusal with. The host's store is the one that enforces them: the view only checks no answer exceeds its count.
function recordLimitsOf(given, profile) {
  if (given === undefined) return RECORD_LIMITS;
  if (profile !== 'local') throw new TypeError('openNative: only a local host hands the run its own record limits');
  const keys = Object.keys(RECORD_LIMITS);
  // Read once, so a getter cannot answer one number to the check and another to the run.
  const taken = given && typeof given === 'object' && Object.keys(given).length === keys.length ? Object.fromEntries(keys.map((key) => [key, given[key]])) : null;
  if (!taken || !keys.every((key) => Number.isSafeInteger(taken[key]) && taken[key] > 0)) {
    throw new TypeError(`openNative: record limits are exactly ${keys.join(', ')}, each a positive whole number`);
  }
  return Object.freeze(taken);
}
// The records folder's own name (no path), which a LOCAL host may hand so a refusal can name the folder a maker knows: a hosted
// runtime's folders are not the maker's to name. A name with a separator or a control character is no folder's own name: refused.
function recordFolderOf(given, profile) {
  if (given === undefined) return null;
  if (profile !== 'local') throw new TypeError('openNative: only a local host names the run\'s records folder');
  if (typeof given !== 'string' || given.length === 0 || given.length > 255 || /[\\/\u0000-\u001f\u007f-\u009f]/.test(given) || given === '.' || given === '..') {
    throw new TypeError('openNative: the records folder is named by its own name, with no path');
  }
  return given;
}
// The explicit managed download's restore, which a LOCAL host may hand (`invocation.managed`, { restore(args) }): it proves what the
// host's binding store names through the run's own read session and puts it back into the spec. A hosted runtime has no store of
// the maker's to restore from, so one handed by a hosting host is refused, as is anything that is not such a port.
function managedPortOf(given, profile) {
  if (given === undefined) return null;
  if (profile !== 'local') throw new TypeError('openNative: only a local host hands the run a managed restore');
  const restore = own(given, 'restore');
  if (typeof restore !== 'function') throw new TypeError('openNative: a managed restore is { restore(args) }');
  return Object.freeze({ restore: (args) => Reflect.apply(restore, given, [args]) });
}
// What a managed restore answers the engine: the ids it put back into the spec, by inventory class (contract/managed-restore-report.js
// subtractRestored), copied as strings so nothing of the host's is kept.
function restoredIdsOf(answer) {
  const ids = own(answer, 'restoredIds');
  const out = Object.create(null);
  for (const kind of ['views', 'charts']) {
    const list = own(ids, kind);
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((id) => typeof id === 'string')) throw new TypeError(`a managed restore answers its restored ${kind} as ids`);
    out[kind] = Object.freeze([...list]);
  }
  return Object.freeze({ restoredIds: Object.freeze(out) });
}


module.exports = {
  admitSelection, selectionByRule, createAppBinding, boundPublish, MAX_UNIQUE_NAME, own, recordLimitsOf, recordFolderOf, managedPortOf, restoredIdsOf,
};
