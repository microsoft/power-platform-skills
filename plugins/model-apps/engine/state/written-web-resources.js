'use strict';
// The spec's web resources a build of this app made, each with the content it was last given: how a later build from this workspace tells its own, untouched one
// from one that somebody else made or changed since (engine/build/writer/web-resources.js). Nothing in Dataverse says so: a name, an equal content or a place in
// the solution is no proof of who made a web resource.
//
// One small file per environment, solution and app: `<workspace>/written-web-resources/<sha256>.json`,
//   { "version": 1, "environment": "<fingerprint>", "webResources": { "contoso_/scripts/form.js": { "id": "<row id>", "content": "<hash of the deployed bytes>" } } }
// A file that is missing, does not read back whole or is another environment's or app's names nothing, and one that cannot be written is not written: the web
// resource is then left as it is, and the build says how to go on.
const { sha256Of } = require('./hashing.js');
const { createPageOwnershipRecords } = require('./page-ownership-records.js');

const DIRECTORY = 'written-web-resources';
const isWhole = (held) => held !== null && typeof held === 'object' && typeof held.id === 'string' && typeof held.content === 'string';

function openWrittenWebResources(ports, { workspaceDir, environment, solution, app }) {
  const { files } = ports;
  const { environmentFingerprint, workspaceRoot } = createPageOwnershipRecords(ports);
  // Names are compared as Dataverse compares them, without regard to case.
  const keyOf = (name) => String(name).toLowerCase();
  let known;
  const place = (create) => {
    const root = workspaceRoot(workspaceDir, create);
    const dir = root && workspaceRoot(files.join(root, DIRECTORY), create);
    if (!dir) return null;
    const fingerprint = environmentFingerprint(environment);
    const name = sha256Of(ports)(JSON.stringify([fingerprint, String(solution).toLowerCase(), String(app).toLowerCase()]));
    return { file: files.join(dir, `${name}.json`), fingerprint };
  };
  const load = () => {
    if (known) return known;
    known = new Map();
    try {
      const at = place(false);
      const stat = at && files.lstat(at.file);
      if (!stat || !stat.isFile() || stat.nlink !== 1) return known;
      const record = JSON.parse(files.readText(at.file));
      if (record.version !== 1 || record.environment !== at.fingerprint) return known;
      for (const [name, held] of Object.entries(record.webResources)) if (isWhole(held)) known.set(keyOf(name), { id: held.id, content: held.content });
    } catch { known = new Map(); }
    return known;
  };
  return {
    /** What a build last gave the web resource of this name: { id, content }, or null. */
    of: (name) => load().get(keyOf(name)) || null,
    /** A build gave it this content. */
    keep(name, id, content) {
      load().set(keyOf(name), { id: String(id).toLowerCase(), content });
      try {
        const at = place(true);
        const webResources = Object.fromEntries([...known].sort(([a], [b]) => (a < b ? -1 : 1)));
        // `rnd`: no draw of the host's random numbers, so every id a build makes after this is the one it was without this file (the app's build lease keeps a second writer out).
        files.writeAtomic(at.file, `${JSON.stringify({ version: 1, environment: at.fingerprint, webResources })}\n`, { rnd: 'build' });
      } catch { /* as said */ }
    },
  };
}

module.exports = { DIRECTORY, openWrittenWebResources };
