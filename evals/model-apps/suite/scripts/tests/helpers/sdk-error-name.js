'use strict';
// The vendored SDK bundle is minified, so its error classes' `constructor.name` (and the `name` they set from it) is whatever
// letter the bundler chose — ConnectionError was 'x' in one build and 'D' in the next — and changes with every SDK bump. A test
// that pins how an error is typed names an SDK error by the export it is exactly an instance of (ConnectionError, SdkError, …):
// the name callers test it by, which a bump does not move.
const bundle = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');

const SDK_ERRORS = Object.entries(bundle).filter(([, value]) => typeof value === 'function' && value.prototype instanceof Error);

/** The SDK export `err` is exactly an instance of (its own class, not a subclass's parent), or undefined for any other value. */
function sdkErrorName(err) {
  if (!err || typeof err !== 'object') return undefined;
  const found = SDK_ERRORS.find(([, ctor]) => err.constructor === ctor);
  return found ? found[0] : undefined;
}

module.exports = { sdkErrorName };
