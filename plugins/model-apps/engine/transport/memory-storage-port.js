'use strict';
// A `storage` port (engine/ports/storage.js) held in memory: what a host with no file system — a browser, a worker, a test —
// can hand the engine for its SDK workspaces. 'apply' is ONE workspace kept for the port's life (the persistent workspace a
// provision reads back on its next run); every other purpose ('preview', 'isolated-read', 'scratch') is a fresh bounded
// support/memory-storage.js workspace per open, dropped at release.
//
// The caller never gets the workspace itself, only a view of it: once its session is released the view refuses every call, so a
// late write cannot reach a workspace another session may hold by then (the apply one is shared). Release is safe to call again
// and frees an allocation once, dropping a scratch workspace with it. An open that fails after it allocated cleans up its allocation
// before it answers; so does an open whose observer throws (see open).
//
// The host may watch and steer it (engine/tests/helpers/memory-host.js does, for its event log and injected failures):
//   refuse(message)               the answer to a call the contract refuses (default: a rejected TypeError);
//   failOpen({ role, purpose })   an Error to fail this open with after it allocated, or nothing;
//   onOpen({ role, purpose, failed? }), onCall({ role, purpose, method, args }), onRelease({ role, purpose }).
// Nothing is persisted across a restart; a quota is the workspace bounds (`maxBytes`, `maxEntries`).

const { takeStorageRequest, STORAGE_PURPOSES } = require('../ports/storage.js');
const { createMemoryStorage } = require('../support/memory-storage.js');

const DEFAULT_BOUNDS = Object.freeze({ maxBytes: 8 * 1024 * 1024, maxEntries: 10_000 });
const none = () => {};

/**
 * @param {object} [options]
 * @param {string[]} [options.purposes]  the purposes this port serves (default: every purpose of the contract)
 * @param {number} [options.maxBytes]    the bound of one workspace
 * @param {number} [options.maxEntries]  the bound of one workspace
 * @param {object} [options.hooks]       see the header
 * @returns {{ port: { purposes: string[], open: Function }, applyWorkspace: object, state: () => object, livePurposes: () => string[] }}
 */
function createMemoryStoragePort(options = {}) {
  const purposes = Object.freeze([...(options.purposes || STORAGE_PURPOSES)]);
  const bounds = { maxBytes: options.maxBytes || DEFAULT_BOUNDS.maxBytes, maxEntries: options.maxEntries || DEFAULT_BOUNDS.maxEntries };
  const hooks = options.hooks || {};
  const refuse = hooks.refuse || ((message) => Promise.reject(new TypeError(message)));
  const failOpen = hooks.failOpen || none;
  const onOpen = hooks.onOpen || none;
  const onCall = hooks.onCall || none;
  const onRelease = hooks.onRelease || none;
  const applyWorkspace = createMemoryStorage(bounds);
  const counts = { opened: 0, released: 0, allocated: 0, live: new Set() };

  // A hook is the host's code: one that throws answers its own error, once, as the rejection of the call it observed (never a
  // synchronous throw out of a promise-returning method), and leaves the port as if that open or call had not been made.
  function open(request) {
    try {
      return openSession(request);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  function openSession(request) {
    const taken = takeStorageRequest(request);
    if (taken.problems.length) return refuse('storage.open: { role, purpose } (apply is the provision role only)');
    const { role, purpose } = taken.value;
    if (!purposes.includes(purpose)) return refuse(`storage.open: the purpose ${purpose} is not one this host declared`);
    const failure = failOpen({ role, purpose });
    // A fresh workspace is an allocation of its own; the apply workspace is the port's, allocated once.
    const ephemeral = purpose !== 'apply';
    if (failure) {
      // An injected failure is answered before anything is kept: no allocation of it is ever observable, as if it had been made and freed.
      onOpen({ role, purpose, failed: true });
      return Promise.reject(failure);
    }
    // The session, not the view's methods, holds the workspace, so release can let a scratch workspace go even while its
    // holder keeps the (by then refusing) view: a released session retains none of the text it was given.
    const session = { purpose, released: false, workspace: ephemeral ? createMemoryStorage(bounds) : applyWorkspace };
    const methods = Object.keys(session.workspace).filter((method) => typeof session.workspace[method] === 'function');
    const settle = () => {
      session.released = true;
      session.workspace = null;
      counts.live.delete(session);
      if (ephemeral) counts.allocated -= 1;
    };
    if (ephemeral) counts.allocated += 1;
    counts.opened += 1;
    counts.live.add(session);
    try {
      onOpen({ role, purpose });
    } catch (error) {
      settle();
      counts.opened -= 1;
      throw error;
    }
    const view = {};
    for (const method of methods) {
      view[method] = (...args) => {
        if (session.released) return refuse(`storage.${method}: the ${purpose} storage was released`);
        try {
          onCall({ role, purpose, method, args });
        } catch (error) {
          return Promise.reject(error);
        }
        return session.workspace[method](...args);
      };
    }
    return Promise.resolve({
      storage: Object.freeze(view),
      release() {
        if (session.released) return Promise.resolve();
        settle();
        counts.released += 1;
        try {
          onRelease({ role, purpose });
        } catch (error) {
          return Promise.reject(error);
        }
        return Promise.resolve();
      },
    });
  }
  return {
    port: Object.freeze({ purposes, open }),
    // The persistent workspace itself, for the host that seeds or inspects it outside any session (never handed to the engine).
    applyWorkspace,
    state: () => ({ opened: counts.opened, released: counts.released, allocated: counts.allocated, live: counts.live.size }),
    livePurposes: () => [...counts.live].map((session) => session.purpose),
  };
}

module.exports = { createMemoryStoragePort };
