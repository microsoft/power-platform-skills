'use strict';
// How a result that reports a failure by value carries the failure itself. Pure and free of Node: the read (the sitemap reads of
// engine/features/app/sitemap-pages.js) attaches its failures with it, and host/retry-policy.js, whose `retryFrom` reads the cause back,
// re-exports it for the build.

// A result that reports a failure BY VALUE (`{ ok: false, error: '...' }`, `{ kind: 'failed', detail: '...' }` - a listing never throws) flattens the failure to a string, and a string holds the SDK's url and
// whatever the maker named in it. The failure itself rides along as `cause`, for the halt raised around the result to decide from (`retryFrom(result.cause, result.detail)`). NOT enumerable on a result
// that is printed or compared (the genpage backend's), so the result serializes and compares as it always did; a result that is only read in process may carry it plain. Not an object: nothing is added.
function withCause(result, failure) {
  if (isObject(failure) && isObject(result)) Object.defineProperty(result, 'cause', { value: failure, enumerable: false, configurable: true, writable: true });
  return result;
}

const isObject = (value) => !!value && typeof value === 'object';

module.exports = { withCause };
