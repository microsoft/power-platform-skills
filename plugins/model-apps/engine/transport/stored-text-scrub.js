'use strict';
// The workspace storage the SDK writes through, with the tokens taken out of every text it is asked to write.
//
// The SDK writes each file of its workspace — an artifact, its metadata, the manifest — through `writeTextAtomic(key, text)`, and
// through nothing else, so this is every file the SDK writes. Everything else is the storage's own and runs ON the storage: a
// method is called with the storage as `this` and an accessor is read from it, because a storage may keep its state in `#private`
// fields, which only the object they were made for can read (a wrapper that is merely a child of the storage would be `this`
// instead, and fail). The wrapper is a Proxy over an empty child of the storage — not over the storage itself, whose own frozen
// members would bind what a Proxy may answer — so the SDK still finds the folder (`pathFor`, `getRoot`) and an `instanceof` still
// holds; a value set through it is set on the storage.
//
// `redact(text) => text` is the host's: the Node host passes host/output-redaction.js `redactOutput`, which knows the tokens this
// process obtained. A storage without `writeTextAtomic` (or a non-object) is returned as it is.

/**
 * @template T
 * @param {T} storage
 * @param {(text: string) => string} redact
 * @returns {T}
 */
function scrubStoredText(storage, redact) {
  if (storage === null || typeof storage !== 'object' || typeof storage.writeTextAtomic !== 'function') return storage;
  const writeTextAtomic = function writeTextAtomicWithoutTokens(key, text, ...rest) {
    return storage.writeTextAtomic(key, typeof text === 'string' ? redact(text) : text, ...rest);
  };
  // One function per member, so that a member read twice is the same function, as it is on the storage.
  const onStorage = new Map();
  return new Proxy(Object.create(storage), {
    get(target, key) {
      if (key === 'writeTextAtomic') return writeTextAtomic;
      const value = Reflect.get(storage, key, storage);
      if (typeof value !== 'function' || key === 'constructor') return value;
      if (!onStorage.has(value)) onStorage.set(value, function onTheStorage(...args) { return value.apply(storage, args); });
      return onStorage.get(value);
    },
    set(target, key, value) {
      return Reflect.set(storage, key, value, storage);
    },
  });
}

module.exports = { scrubStoredText };
