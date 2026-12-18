'use strict';

// Request handling and output redaction for the /design-eval scripts. Values (the preview URL, the app folder, screens,
// task labels) arrive only as JSON on stdin inside a quoted heredoc, so a shell never parses them.

const NAVIGATION_TIMEOUT_MS = 30000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const isString = (v) => typeof v === 'string';
const isStringList = (v) => Array.isArray(v) && v.every(isString);
const isBoolean = (v) => typeof v === 'boolean';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isList = (v) => Array.isArray(v);

// `fields` maps each allowed key to a type check; any other key, or a wrong type, fails closed.
function parseRequest(text, fields) {
  let request;
  try { request = JSON.parse(text); } catch (error) { return { error: `The stdin request is not valid JSON: ${error.message}` }; }
  if (!isObject(request)) return { error: 'The stdin request must be a JSON object.' };
  for (const [key, value] of Object.entries(request)) {
    if (!Object.prototype.hasOwnProperty.call(fields, key)) return { error: `Unknown field in the stdin request: ${key}` };
    if (!fields[key](value)) return { error: `Field ${key} in the stdin request has the wrong type.` };
  }
  return { request };
}

// The app's own web preview runs on this machine; any other host is refused, and so are credentials, a query, or a path.
//   http://localhost:8081/?x=1  ->  http://localhost:8081
function normalizePreviewUrl(value) {
  let u;
  try { u = new URL(String(value || '').trim()); } catch { return { error: 'Not a valid URL. Give the preview address, for example http://localhost:8081.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: `Only http and https URLs can be evaluated, not ${u.protocol}` };
  if (u.username || u.password) return { error: 'Remove the user name and password from the URL.' };
  if (!LOOPBACK.has(u.hostname)) return { error: 'The design evaluation runs against the app\'s local web preview only (localhost, 127.0.0.1, or [::1]).' };
  return { url: u.origin };
}

const WEB_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
function redactUrl(value) {
  try {
    const u = new URL(value);
    if (!WEB_PROTOCOLS.has(u.protocol)) return u.protocol;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return String(value);
  }
}

const DATA_URL = /\bdata:[\w.+-]*(?:\/[\w.+-]*)?(?:;[^,\s'"<>()]*)*,[^\s'"<>()]*/gi;
const RELATIVE_URL = /((?:^|["'\s(,=])\.{0,2}\/[^\s"'()<>?#,]*)[?#][^\s"'()<>,]*/g;
function redactUrlsInText(text) {
  return String(text).replace(DATA_URL, 'data:').replace(/\b(?:https?|wss?):\/\/[^\s'"<>()]+/g, redactUrl);
}
function redactUrlsInMarkup(text) {
  return redactUrlsInText(text).replace(RELATIVE_URL, '$1');
}

// Every string in the evidence has URLs cut to origin and path before it is written.
function sanitizeDeep(value) {
  if (typeof value === 'string') return redactUrlsInMarkup(value);
  if (Array.isArray(value)) return value.map(sanitizeDeep);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeDeep(v)]));
  return value;
}

const firstLine = (e, max = 300) => String((e && e.message) || e).split('\n')[0].slice(0, max);

module.exports = {
  NAVIGATION_TIMEOUT_MS, firstLine, isBoolean, isList, isObject, isString, isStringList,
  normalizePreviewUrl, parseRequest, redactUrl, redactUrlsInMarkup, redactUrlsInText, sanitizeDeep,
};
