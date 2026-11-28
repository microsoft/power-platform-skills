'use strict';
// A plain JSON codec for journal records: `{"schemaVersion":<n>,"scope":"<scope>","value":<value>}` and a newline.
// A record of another version is refused, never read as empty; a record of another scope is not this scope's record.

const { JOURNAL_VERSION_UNKNOWN, journalError } = require('../ports/journal.js');

function createJsonCodec({ schemaVersion = 1, maxBytes = 1 << 20 } = {}) {
  return {
    maxBytes,
    encode(scope, value) {
      if (value === null || value === undefined) return null;
      return `${JSON.stringify({ schemaVersion, scope, value })}\n`;
    },
    decode(scope, text) {
      const record = JSON.parse(text);
      if (!record || typeof record !== 'object' || record.schemaVersion !== schemaVersion) {
        throw journalError(JOURNAL_VERSION_UNKNOWN, `the record of ${scope} has version ${record && record.schemaVersion}, which this engine does not know; it is left as it is`);
      }
      if (record.scope !== scope) throw new Error(`the record stored for ${scope} is the record of another scope`);
      return record.value;
    },
  };
}

module.exports = { createJsonCodec };
