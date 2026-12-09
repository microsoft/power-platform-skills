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

module.exports = { admitSelection, createAppBinding, boundPublish, MAX_UNIQUE_NAME };
