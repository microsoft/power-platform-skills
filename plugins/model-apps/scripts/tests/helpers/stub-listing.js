'use strict';
// Changes how ONE folder lists, without touching the folder: a listing of STUB_LISTING_DIR answers its real entries (in the order the
// volume gives them, or reversed) and then names that are not there. A test can then hold a command line to the bounds of a listing of
// a million names (the command line's own record limits) without writing a million files, to an enumeration order the volume would not
// give, or to records that appear between two listings (a build writing while the plan reads). Both listings a plan makes are
// covered: `fs.readdirSync` (the older plan's and the apply's, host/page-ownership-records.js) and `fs.opendirSync` (the records
// store's, scripts/host/node/records.js, which reads its names as bytes). A name that is not there reads as a file that went away
// between the listing and its read, which every route skips.
//
// install(env) is used twice, over the same variables, so that one scenario is one observation for every route that reads it: by
// stub-listing-preload.js in a spawned command line, and in process around the apply's own candidate resolver
// (helpers/teardown-plan-oracle.js deleteMembership).
//
//   STUB_LISTING_DIR      the folder whose listings change; nothing changes without it;
//   STUB_LISTING_MATCHES  how many page-ownership names (`page-ownership.`, counting the real ones) the listing holds in all;
//   STUB_LISTING_SCANNED  how many names it holds in all (the rest are `stub-<n>.txt`); at least the real and page-ownership names;
//   STUB_LISTING_REVERSE  '1': the real entries in the reverse of the volume's order;
//   STUB_LISTING_LATER    names (comma-separated) the folder's first SCAN leaves out and every later one holds: a plan reads its
//                         ownership records and its pending creations in two scans, and these appear between them. A scan by
//                         `fs.readdirSync` is one listing; the records store's is two enumerations by `fs.opendirSync` (it lists the
//                         folder again after reading what it listed, and retries when the two differ: scripts/host/node/records.js list),
//                         so a name that appeared between those would be caught as a change, not hidden from the scan.
const fs = require('node:fs');
const path = require('node:path');

const PREFIX = 'page-ownership.';

/**
 * Stub the listings of env.STUB_LISTING_DIR as the variables above say; answers what undoes it.
 * @param {Record<string, string|undefined>} env
 * @returns {() => void}
 */
function install(env) {
  const folder = env.STUB_LISTING_DIR && path.resolve(env.STUB_LISTING_DIR);
  // The command line may list the folder by its real path, which on macOS is not the path a test was handed: the temporary folder
  // is under /var, a link to /private/var. So a path is the folder when it resolves to it, or when both are one real folder; the
  // real path is asked only of a path with the folder's own name.
  const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const realFolder = folder && realOf(folder);
  const reverse = env.STUB_LISTING_REVERSE === '1';
  const later = new Set(String(env.STUB_LISTING_LATER || '').split(',').filter(Boolean));
  const same = (given) => {
    if (!folder || (typeof given !== 'string' && !Buffer.isBuffer(given))) return false;
    const resolved = path.resolve(String(given));
    if (resolved === folder) return true;
    return path.basename(resolved) === path.basename(folder) && Boolean(realFolder) && realOf(resolved) === realFolder;
  };
  // How many listings of the folder each API has answered, and how many of them are the first scan: LATER's names are left out of those.
  const listings = { readdir: 0, opendir: 0 };
  const FIRST_SCAN = { readdir: 1, opendir: 2 };
  const shown = (api, real, nameOf) => {
    listings[api] += 1;
    const kept = listings[api] <= FIRST_SCAN[api] ? real.filter((entry) => !later.has(nameOf(entry))) : real;
    return reverse ? [...kept].reverse() : kept;
  };

  // The names a listing of the folder adds to the real ones: creation receipts named by their number (canonical names, so each is a
  // receipt to every route until it is read), then names of nothing a plan reads.
  function added(real) {
    const matches = Number(env.STUB_LISTING_MATCHES || 0);
    const scanned = Number(env.STUB_LISTING_SCANNED || 0);
    const names = [];
    for (let n = real.filter((name) => name.startsWith(PREFIX)).length; n < matches; n += 1) {
      names.push(`${PREFIX}created.${n.toString(16).padStart(64, '0')}.json`);
    }
    for (let n = 0; real.length + names.length < scanned; n += 1) names.push(`stub-${n}.txt`);
    return names;
  }

  const readdirSync = fs.readdirSync;
  fs.readdirSync = function stubbedReaddir(given, options) {
    const real = readdirSync.apply(this, arguments);
    if (!same(given) || (options && typeof options === 'object' && options.withFileTypes)) return real;
    const ordered = shown('readdir', real, String);
    const extra = added(ordered.map(String));
    const asBytes = options === 'buffer' || (options && options.encoding === 'buffer');
    return ordered.concat(asBytes ? extra.map((name) => Buffer.from(name)) : extra);
  };

  const opendirSync = fs.opendirSync;
  fs.opendirSync = function stubbedOpendir(given, options) {
    const dir = opendirSync.apply(this, arguments);
    if (!same(given)) return dir;
    const asBytes = options && options.encoding === 'buffer';
    const readSync = dir.readSync.bind(dir);
    // The whole listing, made at the first read: the real entries as the volume gave them (or reversed), then the added names.
    let entries = null;
    let next = 0;
    dir.readSync = () => {
      if (entries === null) {
        const real = [];
        for (let entry = readSync(); entry !== null; entry = readSync()) real.push(entry);
        const ordered = shown('opendir', real, (entry) => String(entry.name));
        const extra = added(ordered.map((entry) => String(entry.name)));
        entries = ordered.concat(extra.map((name) => ({
          name: asBytes ? Buffer.from(name) : name, isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false,
        })));
      }
      return next < entries.length ? entries[next++] : null;
    };
    return dir;
  };

  return () => {
    fs.readdirSync = readdirSync;
    fs.opendirSync = opendirSync;
  };
}

module.exports = { install };
