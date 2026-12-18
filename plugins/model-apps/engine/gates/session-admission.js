'use strict';
// The admission of engine/gates/session-root.js, apart: the error codes of the root, and the judgement of a declaration against the
// admission table, the host's profile and offers, and the storage port's purposes — pure, no I/O, every value read once. What the
// root cannot hand is refused BY NAME before anything opens (see the head of session-root.js for the list).

const { takeStorageRequest } = require('../ports/storage.js');
const { ADMISSION, admissionNeeds, missingAtAdmission } = require('../ports/requirements.js');
const { READ_MODEL_APP_SURFACE, SESSION_SURFACE_UNAPPROVED } = require('../transport/read-only-session.js');
const { readsThroughSession } = require('../transport/read-policy.js');

const CODES = Object.freeze({
  DECLARATION_INVALID: 'SESSION_DECLARATION_INVALID',
  WRITE_UNDECLARED: 'SESSION_WRITE_UNDECLARED',
  WRITE_UNSUPPORTED: 'SESSION_WRITE_UNSUPPORTED',
  CHILD_VIEW_UNSUPPORTED: 'SESSION_CHILD_VIEW_UNSUPPORTED',
  SURFACE_UNAPPROVED: SESSION_SURFACE_UNAPPROVED,
  CAPABILITY_UNAVAILABLE: 'SESSION_CAPABILITY_UNAVAILABLE',
  STORAGE_UNAVAILABLE: 'SESSION_STORAGE_UNAVAILABLE',
  THEME_SCOPE_FOREIGN: 'APP_THEME_READ_INCOMPLETE',
  CANCELLED: 'SESSION_CANCELLED',
  LEAKED: 'SESSION_LEAKED',
  RELEASE_FAILED: 'SESSION_RELEASE_FAILED',
  WORK_OUTLIVED_USE: 'SESSION_WORK_OUTLIVED_USE',
  USE_UNSETTLED: 'SESSION_USE_UNSETTLED',
  DISPOSE_FAILED: 'SESSION_DISPOSE_FAILED',
  STORAGE_RETAINED: 'SESSION_STORAGE_RETAINED',
  STORAGE_QUARANTINED: 'SESSION_STORAGE_QUARANTINED',
  TRANSPORT_CLOSE_FAILED: 'SESSION_TRANSPORT_CLOSE_FAILED',
  CANCEL_UNSUBSCRIBE_FAILED: 'SESSION_CANCEL_UNSUBSCRIBE_FAILED',
  CANCEL_UNREADABLE: 'SESSION_CANCEL_UNREADABLE',
  CLEANUP_FAILED: 'SESSION_CLEANUP_FAILED',
  DRAIN_CLOCK_FAILED: 'SESSION_DRAIN_CLOCK_FAILED',
});
const FAMILY_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const MAX_FAMILIES = 8;
const DECLARATION_KEYS = Object.freeze(['operation', 'facts', 'families']);
const FAMILY_KEYS = Object.freeze(['name', 'role', 'purpose', 'access', 'surface', 'theme']);

const refusal = (code, why) => ({ refusal: Object.freeze({ code, why }) });

// A plain object's own data, read once into a null-prototype copy, or the reason it is not one. Nothing is called: an accessor is
// refused unread, so a getter that answers differently on a second read never decides anything.
function ownData(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { why: `${label} is not an object` };
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return { why: `${label} is not a plain object` };
  if (Object.getOwnPropertySymbols(value).length) return { why: `${label} has a symbol key` };
  const copy = Object.create(null);
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!('value' in descriptor)) return { why: `${label}.${key} is an accessor` };
    copy[key] = descriptor.value;
  }
  return { value: copy };
}

// A real Array's elements, read by index descriptor (never through an iterator or a getter), or the reason it is not one.
function ownList(value, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return { why: `${label} is not a list` };
  if (Object.getOwnPropertySymbols(value).length) return { why: `${label} has a symbol key` };
  const { length } = value;
  const items = [];
  for (const key of Object.getOwnPropertyNames(value)) {
    if (key === 'length') continue;
    const index = Number(key);
    if (!Number.isSafeInteger(index) || String(index) !== key || index >= length) return { why: `${label} has '${key}', which a list does not` };
  }
  for (let i = 0; i < length; i += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, i);
    if (!descriptor || !('value' in descriptor)) return { why: `${label}[${i}] is missing or an accessor` };
    items.push(descriptor.value);
  }
  return { value: items };
}

// One family, judged on its snapshot. What the root cannot hand is refused BY NAME before any unknown key is, so a caller learns
// that a child view or a custom surface is unsupported rather than merely malformed.
function familyAdmission(raw, i, op, seen) {
  const own = ownData(raw, `family ${i}`);
  if (own.why) return refusal(CODES.DECLARATION_INVALID, own.why);
  const family = own.value;
  const label = typeof family.name === 'string' ? `family '${family.name}'` : `family ${i}`;
  if ('of' in family) return refusal(CODES.CHILD_VIEW_UNSUPPORTED, `${label} is a view of another family, which this root does not make yet`);
  if ('theme' in family && family.theme !== true) return refusal(CODES.DECLARATION_INVALID, `${label}: theme is true when given`);
  if ('options' in family || 'readPosts' in family) return refusal(CODES.SURFACE_UNAPPROVED, `${label} asks for SDK options or read POSTs, which a read session does not take`);
  if ('surface' in family && family.surface !== READ_MODEL_APP_SURFACE) return refusal(CODES.SURFACE_UNAPPROVED, `${label} asks for a surface other than the approved one`);
  if ('access' in family && family.access !== 'read') {
    if (family.access === 'write') {
      return ADMISSION[op].mutates
        ? refusal(CODES.WRITE_UNSUPPORTED, `${label} writes, which this root does not open (writes go through the write scopes)`)
        : refusal(CODES.WRITE_UNDECLARED, `${label} writes, but ${op} declares no mutation`);
    }
    return refusal(CODES.DECLARATION_INVALID, `${label}: access is 'read'`);
  }
  if ('orgUrl' in family) return refusal(CODES.DECLARATION_INVALID, `${label} names a target of its own; the run's transport is pinned to one`);
  const extra = Object.keys(family).find((key) => !FAMILY_KEYS.includes(key));
  if (extra !== undefined) return refusal(CODES.DECLARATION_INVALID, `${label} has '${extra}', which a family does not take`);
  if (typeof family.name !== 'string' || !FAMILY_NAME.test(family.name)) return refusal(CODES.DECLARATION_INVALID, `family ${i} has no valid name`);
  if (seen.has(family.name)) return refusal(CODES.DECLARATION_INVALID, `the family name '${family.name}' is used twice`);
  const request = takeStorageRequest({ role: family.role, purpose: family.purpose });
  if (request.problems.length) return refusal(CODES.DECLARATION_INVALID, `${label}: role and purpose are not a storage request`);
  seen.add(family.name);
  return { family: Object.freeze({ name: family.name, role: request.value.role, purpose: request.value.purpose, theme: family.theme === true }) };
}

/**
 * Admit a declaration: snapshot it, and judge it against the admission table, the host's profile and offers, and the storage
 * port's purposes. Pure; no I/O; reads every value once.
 * @param {unknown} declaration `{ operation, facts, families: [{ name, role, purpose, access?: 'read', surface? }] }`
 * @param {{ profile: 'local' | 'hosting', offers: ReadonlyArray<object>, storagePurposes: ReadonlyArray<string> }} host
 * @returns {{ admitted: Readonly<{ operation: string, facts: object, needs: ReadonlyArray<object>, families: ReadonlyArray<object> }> }
 *   | { refusal: Readonly<{ code: string, why: string }> }}
 */
function admitDeclaration(declaration, { profile, offers, storagePurposes }) {
  const top = ownData(declaration, 'the declaration');
  if (top.why) return refusal(CODES.DECLARATION_INVALID, top.why);
  const extra = Object.keys(top.value).find((key) => !DECLARATION_KEYS.includes(key));
  if (extra !== undefined) return refusal(CODES.DECLARATION_INVALID, `the declaration has '${extra}', which it does not take`);
  const op = top.value.operation;
  if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(ADMISSION, op)) return refusal(CODES.DECLARATION_INVALID, 'the operation is not a known one');
  const facts = ownData(top.value.facts, 'the facts');
  if (facts.why) return refusal(CODES.DECLARATION_INVALID, facts.why);
  const frozenFacts = Object.freeze(facts.value);
  let needs;
  try {
    needs = admissionNeeds(op, frozenFacts);
  } catch (error) {
    return refusal(CODES.DECLARATION_INVALID, String(error && error.message));
  }
  if (frozenFacts.profile !== profile) return refusal(CODES.DECLARATION_INVALID, `the operation was declared for the ${frozenFacts.profile} profile, and this host is ${profile}`);
  const list = ownList(top.value.families, 'families');
  if (list.why) return refusal(CODES.DECLARATION_INVALID, list.why);
  if (list.value.length === 0 || list.value.length > MAX_FAMILIES) return refusal(CODES.DECLARATION_INVALID, `families is a list of 1 to ${MAX_FAMILIES} families`);
  const seen = new Set();
  const families = [];
  for (const [i, raw] of list.value.entries()) {
    const judged = familyAdmission(raw, i, op, seen);
    if (judged.refusal) return judged;
    families.push(judged.family);
  }
  const missing = missingAtAdmission(op, frozenFacts, offers);
  if (missing) {
    const named = [missing.capability, missing.audience, missing.purpose].filter((part) => part !== undefined).join(' ');
    return refusal(CODES.CAPABILITY_UNAVAILABLE, `${op} needs ${named}, which this host does not offer`);
  }
  const purposes = needs.filter((need) => need.capability === 'storage').map((need) => need.purpose);
  for (const family of families) {
    if (!purposes.includes(family.purpose)) return refusal(CODES.DECLARATION_INVALID, `family '${family.name}' opens '${family.purpose}' storage, which ${op} does not need`);
    if (!storagePurposes.includes(family.purpose)) return refusal(CODES.STORAGE_UNAVAILABLE, `this host offers no '${family.purpose}' storage, which family '${family.name}' needs`);
  }
  // Judged last, where the session root judged it before: an operation whose reads are not listed has no policy to open a session under.
  if (!readsThroughSession(op)) return refusal(CODES.DECLARATION_INVALID, `${op} lists no read targets (read-policy.js READ_TARGETS)`);
  return { admitted: Object.freeze({ operation: op, facts: frozenFacts, needs, families: Object.freeze(families) }) };
}

module.exports = { admitDeclaration, SESSION_ROOT_CODES: CODES };
