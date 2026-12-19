'use strict';
// The files of a page's folder in an app folder, as `download` writes them and a rebuild reads them back, and the page name read
// back from a row pac wrote. Pure: text in, text out - the read (download-model-app.js readModelApp) runs these for every page it
// writes, so they live in the engine; host/genpage-sdk.js re-exports them for the page backend and the scripts that used them there.

// pac stores every ASCII `"` in a page name as `\"` - in the page's row and in a navigation title it writes (live-measured:
// `Say "hi" now` became `Say \"hi\" now` in both) - and changes nothing else. This is the inverse: the name pac was given.
// Pages pac created exist on every environment that used an earlier release, so a name read from one is read back through this;
// the SDK stores a name exactly, so nothing is ever written escaped, and sent back as it is a name read this way would not gain a
// backslash on every upload.
function unescapePacName(name) {
  return String(name).replace(/\\"/g, '"');
}

// What a page's `prompt.txt` holds in the folders a download writes. pac wrote the conversation's user messages: the bare text of a
// conversation of one message, and otherwise
//   Conversation with 2 prompts:<CR><LF>1. Show an overview<CR><LF>2. Add a bar chart
// (the same words for one prompt are never used, and the grammar is pac's own, kept so a rebuild from a folder an earlier release
// downloaded and one from this release read the same text). A page with no conversation falls back to its first prompt; one with
// neither has no `prompt.txt` at all - absent, which a build reads as "no prompt supplied", not as an empty one.
function promptTranscript(page) {
  const prompts = ((page && page.conversation) || []).filter((entry) => entry && entry.sender === 'user').map((entry) => String(entry.message));
  if (prompts.length === 1) return prompts[0];
  if (prompts.length > 1) return `Conversation with ${prompts.length} prompts:${prompts.map((p, i) => `\r\n${i + 1}. ${p}`).join('')}`;
  return typeof (page && page.firstPrompt) === 'string' && page.firstPrompt ? page.firstPrompt : undefined;
}

// `config.json` as the maker lays it out: the typed fields and the keys the SDK does not model, in the order the page had them -
//   {"dataSources":["account"],"model":"","actionBindings":[...]}
// `bag.configKeys` is that order; a page without it (created by the SDK in this run) gets the order the SDK writes.
function configJson(page) {
  const bag = (page && page.bag) || {};
  const typed = { dataSources: page.dataSources === undefined ? [] : page.dataSources, model: page.model, connectorBindings: page.connectorBindings, actionBindings: page.actionBindings };
  const keys = Array.isArray(bag.configKeys) && bag.configKeys.length ? bag.configKeys : ['dataSources', 'model', 'connectorBindings', 'actionBindings'];
  const out = {};
  for (const key of keys) {
    const value = Object.prototype.hasOwnProperty.call(typed, key) ? typed[key] : (bag.config || {})[key];
    if (value !== undefined) out[key] = value;
  }
  // A key the typed layer holds that the key list does not name (a list from before it was modeled) is still the page's.
  for (const [key, value] of Object.entries(typed)) if (value !== undefined && !(key in out) && key === 'dataSources') out[key] = value;
  return JSON.stringify(out);
}

// The files of a page's folder in an app folder - what `download` writes under pages/<pageId>/ and a rebuild reads back:
//   page.tsx      the source, exactly as stored (pac wrote it with a BOM and a final CRLF; this adds neither)
//   config.json   the data sources, model and bindings
//   prompt.txt    the prompt text (promptTranscript); not written when the page has none
// Returns { 'page.tsx': text, 'config.json': text, 'prompt.txt'?: text }.
function pageFolderFiles(page) {
  const files = { 'page.tsx': page.source, 'config.json': configJson(page) };
  const prompt = promptTranscript(page);
  if (prompt !== undefined) files['prompt.txt'] = prompt;
  return files;
}

module.exports = { unescapePacName, promptTranscript, configJson, pageFolderFiles };
