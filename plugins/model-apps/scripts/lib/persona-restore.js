'use strict';
// The Node binding of the managed download's persona proof: its logic is engine/features/app/persona-restore.js, which reads only
// through the session it is handed (no Node built-in, no ambient read). This path stays so every caller and ES-module importer keeps
// the API it had; what the module does, and why, is said there.
const { createPersonaProver, JOB_NAME } = require('../../engine/features/app/persona-restore.js');

// One object literal of names, in the order the module had before it moved: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = { createPersonaProver, JOB_NAME };
