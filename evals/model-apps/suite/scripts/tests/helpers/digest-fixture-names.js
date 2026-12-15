'use strict';
// Workspace files the plugin writes carry a 64-hex digest in their names, e.g.
//   page-ownership.created.3f2a2278cbae365f8208e04b3dcd22c28769cfe05a8e1f192fb5b11b30c9ac6b.json
//   managed-bindings.cd77119e0068d9c421c6992a2daeb0c67a7b9e57af16408bca264a8f67f81656.json
// A fixture holding such a file under its real name puts a path of 150 to 180 characters into the plugin, which is installed by
// copying its folder under the user's profile, where Windows can fail on a path over 260 characters (plugin-path-length.test.js
// keeps every tracked path at 140 or less). So a fixture keeps the file under a STORED name — each digest cut to its first 12
// characters, e.g. page-ownership.created.3f2a2278cbae.json — and its test writes the file under the real name into its own temp
// folder before the product reads it. The bytes are the fixture's; only the name it has in the repository is shorter. The real
// names come from the fixture's own record of them (a provenance.json, or a name the test spells out), never from the stored name.
const fs = require('node:fs');
const path = require('node:path');

const DIGEST = /[0-9a-f]{64}/g;
const KEPT = 12;

// The name a file whose real (relative, '/'-separated) name is `real` has in the fixture.
function storedName(real) {
  return real.replace(DIGEST, (digest) => digest.slice(0, KEPT));
}

// The fixture file that holds the file named `real` (relative to the fixture folder `dir`, '/'-separated).
function storedPath(dir, real) {
  return path.join(dir, ...storedName(real).split('/'));
}

// Copies the fixture folder `source` to `dest` and gives each file of `realNames` (relative, '/'-separated) its real name there.
// Two real names that would share a stored name are refused rather than one silently standing for the other.
function copyFixture(source, dest, realNames) {
  const seen = new Map();
  for (const real of realNames) {
    const stored = storedName(real);
    if (seen.has(stored)) throw new Error(`${seen.get(stored)} and ${real} would both be stored as ${stored}: keep more of the digest`);
    seen.set(stored, real);
  }
  fs.cpSync(source, dest, { recursive: true });
  for (const [stored, real] of seen) {
    if (stored !== real) fs.renameSync(path.join(dest, ...stored.split('/')), path.join(dest, ...real.split('/')));
  }
}

module.exports = { storedName, storedPath, copyFixture };
