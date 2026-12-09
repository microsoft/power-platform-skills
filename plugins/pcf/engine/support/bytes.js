'use strict';
// Byte arrays with no host API: a bare V8 isolate has Uint8Array but no Buffer. Each answer is the one Node's Buffer gives
// (Buffer.concat, Buffer#equals), always as a plain Uint8Array of this realm.
//
// Why a byte array is recognised by its internal slot and not by `instanceof`: a host may hand in bytes made in another realm
// (a vm context, an embedder's own), and `instanceof Uint8Array` is false for those. %TypedArray%.prototype[@@toStringTag]'s
// getter reads the [[TypedArrayName]] slot and answers undefined for anything that is not a typed array, so a plain object
// that only claims the tag is not taken for bytes. Buffer is a Uint8Array subclass, so a Buffer is bytes too.
// See: https://tc39.es/ecma262/#sec-get-%typedarray%.prototype-%symbol.tostringtag%
//
// Why the bytes are then read through bytesView and never through the input's own `length`, `[i]` or methods: `length` is an
// ordinary property lookup, so an own `length` property or a subclass getter can claim fewer bytes than the array holds (an own
// `length` of 1 on 'ABC' decoded as 'A' and hashed as 'A'), and a foreign array's methods are another realm's. The intrinsic
// %TypedArray%.prototype getters below read the internal slots ([[ViewedArrayBuffer]], [[ByteOffset]], [[ArrayLength]]), are captured
// once when this module loads (an immutable capture, not state), and give the same answer for every realm's arrays; bytesView builds
// this realm's own plain Uint8Array over exactly those bytes, so every helper reads one kind of object.
// A detached buffer, or a fixed-length view a resizable buffer has shrunk past, has a [[ArrayLength]] the getters report as 0. Those
// views are refused (SUPPORT_DETACHED_BYTES) rather than read as empty: Node's crypto would hash one as the empty message, which is a
// digest of bytes the caller never had. They are told from a real empty array by %TypedArray%.prototype.includes, whose first step,
// ValidateTypedArray, throws for exactly those two. See: https://tc39.es/ecma262/#sec-validatetypedarray
//
// Why bytesView answers the length it read beside the view, and every consumer iterates by that number and by index: the view is an
// ordinary Uint8Array, so its own `length` is again a lookup on the shared prototype, which a script that runs after this module
// loads can replace (a `length` getter answering 1 turned 'ABC' into 'A' in every helper that asked the view). For the same reason
// no helper calls a typed-array method looked up when it runs - set, subarray, slice, the iterator (which destructuring and for...of
// call), Uint32Array.of: the bytes are copied with %TypedArray%.prototype.set captured here (it reads its source by internal slots
// and consults no species constructor), and everything else is an indexed read or write, which no prototype can intercept.
// The one prerequisite left is the global constructors: the helpers build their arrays with `new Uint8Array(n)` (and SHA's
// `new Uint32Array(n)`) as the global bindings name them when they run, so a host must not replace those bindings.

const { SUPPORT_CODES, supportError } = require('./errors.js');

const TYPED_ARRAY_PROTOTYPE = Object.getPrototypeOf(Uint8Array.prototype);
const intrinsicGetter = (key) => Object.getOwnPropertyDescriptor(TYPED_ARRAY_PROTOTYPE, key).get;
const typedArrayName = intrinsicGetter(Symbol.toStringTag);
const typedArrayLength = intrinsicGetter('length');
const typedArrayByteOffset = intrinsicGetter('byteOffset');
const typedArrayBuffer = intrinsicGetter('buffer');
const typedArrayIncludes = TYPED_ARRAY_PROTOTYPE.includes;
const typedArraySet = TYPED_ARRAY_PROTOTYPE.set;
const typedArrayByteLength = intrinsicGetter('byteLength');
// The slot readers of the other two kinds of value that hold bytes, a DataView and an ArrayBuffer. Each throws a TypeError for a value
// without that kind's slots, whatever realm made it. A bare SharedArrayBuffer is not read: the engine does not name that global (shared
// memory is outside what it may touch), so one is a value that holds no bytes it reads. A view of one is read, and said to be shared.
const slotGetter = (proto, key) => Object.getOwnPropertyDescriptor(proto, key).get;
const dataViewBuffer = slotGetter(DataView.prototype, 'buffer');
const dataViewByteOffset = slotGetter(DataView.prototype, 'byteOffset');
const dataViewByteLength = slotGetter(DataView.prototype, 'byteLength');
const arrayBufferByteLength = slotGetter(ArrayBuffer.prototype, 'byteLength');
// The most items an array can hold (ECMAScript's 2^32 - 1), which bounds a list length concatBytes will walk.
const MAX_LIST_LENGTH = 0xffffffff;
const apply = Reflect.apply;

/**
 * Whether `value` is a Uint8Array (or a subclass such as Buffer) from any realm. A view of a detached buffer is still one; the
 * helpers that read it refuse it (see above).
 * @param {unknown} value
 * @returns {boolean}
 */
function isBytes(value) {
  return apply(typedArrayName, value, []) === 'Uint8Array';
}

function detached(what) {
  return supportError(SUPPORT_CODES.DETACHED_BYTES, `${what} is a view of a detached buffer, or past the end of a resized one`);
}

/**
 * This realm's own plain Uint8Array over exactly the bytes `value` holds (the same memory, not a copy), and how many there are, read
 * from the internal slot: iterate the view by this `length`, never by the view's own (see above). Refused when `value` is not a
 * Uint8Array (SUPPORT_NOT_BYTES) or its bytes cannot be read (SUPPORT_DETACHED_BYTES).
 * @param {unknown} value
 * @param {string} [what] how a refusal names the value
 * @returns {{ view: Uint8Array, length: number }}
 */
function bytesView(value, what = 'the value') {
  if (!isBytes(value)) throw supportError(SUPPORT_CODES.NOT_BYTES, `${what} is not a Uint8Array`);
  const length = apply(typedArrayLength, value, []);
  if (length === 0) {
    try {
      apply(typedArrayIncludes, value, [0]);
    } catch {
      throw detached(what);
    }
    return { view: new Uint8Array(0), length: 0 };
  }
  return { view: new Uint8Array(apply(typedArrayBuffer, value, []), apply(typedArrayByteOffset, value, []), length), length };
}

// What anyBytesView answers for a value that holds bytes it cannot reach: a detached buffer, or a fixed-length view past the end of a
// resizable buffer that shrank. Each reports a length of 0, as a genuinely empty value does, so it is told apart rather than read as
// empty.
const UNREACHABLE_BYTES = Object.freeze({ invalid: true });

/**
 * This realm's own plain Uint8Array over the bytes of any value that holds them, from any realm - a typed array of any element
 * type (Buffer included), a DataView or an ArrayBuffer - how many there are, read from the internal slots as bytesView reads them,
 * and whether they are shared memory (a view of a SharedArrayBuffer, which another thread may write while they are read);
 * `{ invalid: true }` for a value that holds bytes which cannot be reached (a detached buffer, a view past the end of a resized one);
 * null for any other value. Nothing of `value` is looked up: no property, method, getter or iterator of it runs, so a plain object,
 * a Buffer with its own `toString` or a Proxy answers by its slots alone, without running any of its code. A bare SharedArrayBuffer
 * answers null: its byteLength getter is SharedArrayBuffer's, which names a global the engine does not touch.
 * @param {unknown} value
 * @returns {{ view: Uint8Array, length: number, shared: boolean } | { invalid: true } | null}
 */
function anyBytesView(value) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return null;
  let span;
  if (apply(typedArrayName, value, []) !== undefined) {
    span = [apply(typedArrayBuffer, value, []), apply(typedArrayByteOffset, value, []), apply(typedArrayByteLength, value, [])];
    // An empty count is either an empty view or a detached or out-of-bounds one; ValidateTypedArray tells them apart (see above).
    if (span[2] === 0) {
      try {
        apply(typedArrayIncludes, value, [0]);
      } catch {
        return UNREACHABLE_BYTES;
      }
    }
  } else {
    span = slotSpan(value);
  }
  if (span === null || span === UNREACHABLE_BYTES) return span;
  try {
    // A detached ArrayBuffer reports a byteLength of 0, and a view over one is refused here (a TypeError), never read as empty.
    return { view: new Uint8Array(span[0], span[1], span[2]), length: span[2], shared: isSharedBuffer(span[0]) };
  } catch {
    return UNREACHABLE_BYTES;
  }
}

// Whether the [[ViewedArrayBuffer]] of a view is a SharedArrayBuffer. A view's buffer is one of the two kinds, and ArrayBuffer's
// byteLength getter throws a TypeError for exactly the shared kind (its first step: IsSharedArrayBuffer is false), whatever realm
// made it, so the shared kind is known without naming the SharedArrayBuffer global.
// See: https://tc39.es/ecma262/#sec-get-arraybuffer.prototype.bytelength
function isSharedBuffer(buffer) {
  try {
    apply(arrayBufferByteLength, buffer, []);
    return false;
  } catch {
    return true;
  }
}

// [buffer, byteOffset, byteLength] of a DataView or an ArrayBuffer, UNREACHABLE_BYTES for a DataView whose bytes cannot be reached,
// or null. A DataView's buffer getter answers for any DataView, detached included, so it names the kind; its byteLength getter then
// throws for a detached or out-of-bounds one. ArrayBuffer's byteLength getter throws for anything but an ArrayBuffer (a
// SharedArrayBuffer included) and answers 0 for a detached one, which anyBytesView's view of it then refuses.
function slotSpan(value) {
  let buffer;
  try {
    buffer = apply(dataViewBuffer, value, []);
  } catch {
    try {
      return [value, 0, apply(arrayBufferByteLength, value, [])];
    } catch {
      return null;
    }
  }
  try {
    return [buffer, apply(dataViewByteOffset, value, []), apply(dataViewByteLength, value, [])];
  } catch {
    return UNREACHABLE_BYTES;
  }
}

// Copies all of `source` (a view bytesView made) into `target` from `at` with the captured `set`. A source detached since its view
// was taken makes `set` throw a TypeError; that is the same coded refusal bytesView gives, and the thrown value is not read.
function copyInto(target, at, source, what) {
  try {
    apply(typedArraySet, target, [source, at]);
  } catch {
    throw detached(what);
  }
}

/**
 * A new array of the first `count` bytes of `bytes`, an array a support helper made itself (it is read by its internal slots too).
 * @param {Uint8Array} bytes
 * @param {number} count no more than the bytes it holds
 * @returns {Uint8Array}
 */
function bytesPrefix(bytes, count) {
  const copy = new Uint8Array(count);
  if (count > 0) copyInto(copy, 0, new Uint8Array(apply(typedArrayBuffer, bytes, []), apply(typedArrayByteOffset, bytes, []), count), 'the bytes');
  return copy;
}

/**
 * A new array holding `value`'s bytes and nothing else: its own ArrayBuffer of exactly its length, so no write to the source
 * (or to the rest of a pooled buffer it sat in) can reach it. The copy is made with this realm's constructor and the captured `set`,
 * never the input's own `slice`: Buffer#slice is a view of the same memory, and a subclass may override `slice` the same way.
 * @param {Uint8Array} value
 * @returns {Uint8Array}
 */
function ownedCopy(value) {
  const { view, length } = bytesView(value, 'the value to copy');
  const copy = new Uint8Array(length);
  copyInto(copy, 0, view, 'the value to copy');
  return copy;
}

// The items of `list`, each read once, before any of them is looked at: a getter on a later item then runs before any view is taken,
// so whatever it does to an earlier item (detaching its buffer) is seen when that item's view is taken, as a coded refusal. A list
// whose length or items cannot be read is a coded refusal too, and what its read threw is not read.
function snapshotList(list) {
  if (!Array.isArray(list)) throw supportError(SUPPORT_CODES.NOT_BYTES, 'concatBytes takes an array of Uint8Arrays');
  try {
    const count = list.length;
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_LIST_LENGTH) throw new TypeError('not a list length');
    const items = [];
    for (let i = 0; i < count; i += 1) items.push(list[i]);
    return items;
  } catch {
    throw supportError(SUPPORT_CODES.NOT_BYTES, 'concatBytes could not read its list of Uint8Arrays');
  }
}

/**
 * The bytes of every array in `list`, in order, in one new array (Buffer.concat's answer). The list is read once, then every item is
 * checked, then the views are taken, then the bytes are copied.
 * @param {Uint8Array[]} list
 * @returns {Uint8Array}
 */
function concatBytes(list) {
  const items = snapshotList(list);
  for (let i = 0; i < items.length; i += 1) {
    if (!isBytes(items[i])) throw supportError(SUPPORT_CODES.NOT_BYTES, `item ${i} is not a Uint8Array`);
  }
  const parts = [];
  let total = 0;
  for (let i = 0; i < items.length; i += 1) {
    parts.push(bytesView(items[i], `item ${i}`));
    total += parts[i].length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].length > 0) copyInto(out, at, parts[i].view, `item ${i}`);
    at += parts[i].length;
  }
  return out;
}

/**
 * Whether `a` and `b` hold the same bytes (Buffer#equals). It returns at the first difference, so it is not a comparison of
 * secrets: a digest compared against an attacker's guess needs a constant-time comparison, which this is not.
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {boolean}
 */
function bytesEqual(a, b) {
  const x = bytesView(a, 'the first value');
  const y = bytesView(b, 'the second value');
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i += 1) if (x.view[i] !== y.view[i]) return false;
  return true;
}

module.exports = { isBytes, bytesView, anyBytesView, bytesPrefix, ownedCopy, concatBytes, bytesEqual };
