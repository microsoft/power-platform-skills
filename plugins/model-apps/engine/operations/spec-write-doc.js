'use strict';
// spec.writeDoc - the design document of an App Spec FILE, written to a file: `model-app-plan.md` beside the spec, or where the caller
// names (write-app-spec-doc.js). It reads the spec, draws the document and its design gaps as spec.render's doc view does (renderDoc -
// with `envUrl`, after reading, read-only, which roles the app has there), and writes it. It changes nothing in an environment; the one
// thing it writes is the caller's local file, through the host's files port.
//
// A local operation only: the spec and the document are paths in the caller's own folders, which a hosted engine has none of and must
// not be handed. A hosted caller asks spec.render for the document's text and keeps it however it keeps files.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { utf8ByteLength } = lazyFunctions(() => require('../support/utf8.js'));
const { renderDoc } = require('./shared/doc-view.js');

// The document's name when the caller names no other: it sits beside the spec, in the working folder the skill made for the app.
const DOC_NAME = 'model-app-plan.md';

module.exports = {
  id: 'spec.writeDoc',
  summary: 'Write the design document of an App Spec file (model-app-plan.md) beside it, or to the path the caller names.',
  mutates: false,
  capabilities: ['files'],
  // run() reads the environment only for a non-empty envUrl, so an empty one needs no environment port.
  conditionalCapabilities: [{ capability: 'environment', when: 'envUrl is given', applies: (input) => Boolean(input.envUrl) }],
  // The methods run() calls on its ports: the files port's path math, its read and its link-refusing writer; the environment's read of
  // the app's roles, when it needs that port.
  calls: { files: ['resolve', 'dirname', 'join', 'readText', 'safeDir', 'writeSafe'], environment: ['readAppAccess'] },
  services: [],
  conditionalServices: [],
  // Beyond its ports: the failure helper (with CODES) for a spec it cannot read, the diagnostics level for the read's evidence, and
  // `wrote`, which tells the dispatcher the document's write returned (create-with-profile.js).
  uses: ['failure', 'safe', 'wrote'],
  // The run's tokens go to the environment's port, so only a run with an envUrl does credential work (bindings.js usesTokens).
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['specFile'],
    properties: {
      specFile: { type: 'string', description: 'the App Spec file (app-spec.json), as a path the host resolves from its working folder' },
      out: { type: 'string', description: `where to write the document (default: ${DOC_NAME} beside the spec)` },
      envUrl: { type: 'string', description: 'the environment whose app roles to read and label the document with' },
    },
  },
  async run({ input, ports, failure, CODES, tokens, safe = false, wrote }) {
    const specPath = ports.files.resolve(input.specFile);
    let spec;
    try {
      spec = migrateAppSpec(JSON.parse(ports.files.readText(specPath)));
    } catch (err) {
      return failure(CODES.SPEC_INVALID, `cannot read app spec at ${specPath}: ${err.message}`);
    }
    // The environment is read before anything is written, and the gaps come back with the document: a failure drawing either leaves no
    // document behind that looks fine. The spec is this run's own parse, so it is drawn as it is (spec.render migrates a copy of the
    // frozen input it is handed); one migration answers what migrating twice did, since a migrated spec is left as it is.
    // The run's tokens go along only when the host gave the engine a token source (the dispatcher); a CLI shim's call is unchanged.
    const read = input.envUrl ? await ports.environment.readAppAccess(input.envUrl, spec, ...(tokens ? [{ tokens }] : [])) : undefined;
    const { markdown, gaps } = renderDoc(spec, input.envUrl, read, safe);
    const docPath = input.out ? ports.files.resolve(input.out) : ports.files.join(ports.files.dirname(specPath), DOC_NAME);
    // A link at the document's folder, or at the document's name, would put the plan wherever it points: both are refused rather than
    // followed. A missing folder is made.
    ports.files.safeDir(ports.files.dirname(docPath), { create: true });
    // The one call that writes the document. The operation changes no environment, so a failure is answered as one that changed
    // nothing - the write's own throw included, read and projected by the dispatcher as it always was: the engine cannot tell a write
    // that throws after saving from one refused before writing (a read-only file, a folder as the target), and a writer that saves and
    // then throws breaks the port's contract. What the engine itself knows is that the call RETURNED: from then on the document is
    // written, so a failure after it (an identity change found once the run ends) says what changed is not known (`wrote`).
    ports.files.writeSafe(docPath, markdown, { encoding: 'utf8' });
    wrote();
    return { docPath, bytes: utf8ByteLength(markdown), warnings: gaps };
  },
  // The answer: the path the caller asked for (resolved by the host), the document's size, and the design gaps drawn from the spec - and,
  // under safe diagnostics, from the projected evidence only.
  result: R.object({
    docPath: R.requested,
    bytes: R.count,
    warnings: R.list(R.authored),
  }),
  DOC_NAME,
};
