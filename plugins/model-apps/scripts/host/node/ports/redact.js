'use strict';
// The `redact` key of the Node ports (scripts/host/node/ports.js composes it): `text(text)` is the text a state module is about to
// hand to ANY store, with every access token this process obtained taken out (lib/output-redaction.js redactOutput, the scrub
// host/safe-fs.js and writeFileAtomic apply to what they write). The scrub is looked up when it is called, so a test that replaces it
// after the ports exist sees its replacement, as the modules did before they were split.
function redactPort() {
  return Object.freeze({ text: (text) => require('../../../lib/output-redaction.js').redactOutput(text) });
}

module.exports = { redactPort };
