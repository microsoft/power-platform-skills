'use strict';
// The pure half of host/genpage-sdk.js: the helpers the build writer and the page scripts read a page, a navigation and an SDK failure
// with, which need nothing of the host. makeGenpageSdk itself stays in the library (it opens an SDK on a throwaway workspace folder, waits
// on the host's clock and reads the vendored files), and is handed to the writer by the lease that holds it (`opts.genpage`).
//
// The page's source digest is the engine's SHA-256 (engine/support/sha256.js), which hashes a string exactly as engine/support/hash.js does with
// Node's crypto (UTF-8, a lone surrogate as U+FFFD; scripts/tests/hash-engine-parity.test.js): a create records the digest of what it
// sent in the build's pending record, and a later build - of this or of an earlier release - compares a page's source against it here.
const { sha256Hex: sha256 } = require('../../support/sha256.js');
// A page's content as the write normalizes it, and the name pac escaped: already engine modules; re-exported so a caller takes every
// page helper the writer uses from one place.
const { sourceText, suppliedButBlank } = require('../pages/content.js');
const { unescapePacName } = require('../pages/page-folder.js');

// The table an SDK failure says is not there, or null when it does not say so. The SDK reads each table's own metadata first and names the table in the request that fails:
//   HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='nosuchtable')?$select=LogicalName%2CSchemaName%2C...&$expand=Attributes(...): Could not find entity nosuchtable
// The error carries `code` CONNECTION_ERROR, `statusCode` 404 and `url`, the request's, and that is what is read - never the message, which is the platform's own words and changes with its version. Only a 404 of the
// table's OWN read - the URL ends at `(LogicalName='<table>')`, before any query string - for a table that was ASKED for means the table is not there: a 404 from a request below it
// (`...(LogicalName='account')/Attributes/...`), from another path, or for a table nobody asked for (one a lookup column points at) is something else - a column read that raced a change, a proxy, a table the caller
// cannot see - and is left as the SDK's own error, as is any other status.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api (a table's definition is read at EntityDefinitions(LogicalName='...'))
// The lookup discovery (engine/read/lookup-metadata.js) tells a missing table with it too: GENPAGE_TABLE_NOT_FOUND here, LOOKUP_TABLE_NOT_FOUND there.
function missingTableOf(error, askedFor) {
  if (!error || error.statusCode !== 404 || typeof error.url !== 'string') return null;
  const named = /\/EntityDefinitions\(LogicalName='([A-Za-z0-9_]+)'\)(?:\?|$)/.exec(error.url);
  const table = named ? named[1].toLowerCase() : null;
  return table !== null && askedFor.includes(table) ? table : null;
}

// Whether a page read from the environment holds what one of the creates sent under its id sent: its name, and its source. `sent` is [{ name, sourceSha256 }] -
// what a create records before it sends (the build's pending record). The two are what a page serves back EXACTLY as written (the SDK stores both verbatim), so
// the test is an exact comparison; a model, the data sources, the bindings and the conversation pass through projections that normalize them, and a proof that
// depended on them could refuse the very page it exists to recognise. A page that holds neither a name nor a source anyone sent under the id is not one of ours:
// it was named, or written, by someone else after the id was known, or edited since.
function holdsWhatWasSent(sent, page) {
  if (!page || typeof page.source !== 'string') return false;
  const digest = sha256(page.source);
  return (sent || []).some((s) => s && s.name === page.name && s.sourceSha256 === digest);
}

// Why a page found under a create's id is not one of ours, for a message: the names the creates sent and what the page is called, and whether its source is any
// that was sent. (`holdsWhatWasSent` having said no.)
function describeDivergence(sent, page) {
  const names = [...new Set((sent || []).map((s) => s.name))];
  const nameSent = names.includes(page.name);
  const sourceSent = typeof page.source === 'string' && (sent || []).some((s) => s.sourceSha256 === sha256(page.source));
  const parts = [];
  if (!nameSent) parts.push(`it is named ${JSON.stringify(page.name)}, and ${names.length === 1 ? 'the create sent' : 'the creates sent'} ${names.map((n) => JSON.stringify(n)).join(' or ')}`);
  if (!sourceSent) parts.push(`its source is not ${(sent || []).length === 1 ? 'the one' : 'any of those'} that ${(sent || []).length === 1 ? 'was' : 'were'} sent`);
  if (nameSent && sourceSent) parts.push('its name and its source were sent by different creates');
  return parts.join(', and ');
}

// The pages a sitemap's `siteMap` (the SDK's App artifact) names, as [{ pageId, name }] with `name` the navigation TITLE - which is
// not the page's own name - in navigation order, each page once.
function genPagesOfSiteMap(siteMap) {
  const seen = new Set();
  const pages = [];
  for (const area of (siteMap && siteMap.areas) || []) {
    for (const group of area.groups || []) {
      for (const sub of group.subAreas || []) {
        if (!sub || sub.type !== 'GenPage' || !sub.genPageId) continue;
        const key = String(sub.genPageId).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        pages.push({ pageId: String(sub.genPageId), name: sub.title });
      }
    }
  }
  return pages;
}

// The tables of the Entity entries of a navigation (`siteMap`, the SDK's App artifact) - the tables the SDK expands, whenever it writes the app, into their active Main forms, public views and
// charts (and only those: a page, a link or a dashboard entry adds none) - as lower-case logical names, each once, in navigation order. An entry is
//   { id: 'sub_0_0_0', type: 'Entity', entity: 'contoso_item', title: 'Items' }
// and the SDK reads it as `type === 'Entity'` with a truthy `entity`, so an entry of that type with no table names none.
function entityTablesOfSiteMap(siteMap) {
  const seen = new Set();
  const tables = [];
  const listOf = (value) => (Array.isArray(value) ? value : []);
  for (const area of listOf(siteMap && siteMap.areas)) {
    for (const group of listOf(area && area.groups)) {
      for (const sub of listOf(group && group.subAreas)) {
        if (!sub || sub.type !== 'Entity' || typeof sub.entity !== 'string' || !sub.entity) continue;
        const table = sub.entity.toLowerCase();
        if (seen.has(table)) continue;
        seen.add(table);
        tables.push(table);
      }
    }
  }
  return tables;
}

// Whether the conversation `now` is `before` plus the turn `turn` - the user's prompt and, when there is one, the agent's reply, in
// that order, at the end. An entry is `{ sender: 'user' | 'agent', message, createdOn }`; its id is not exposed, so the turn is
// recognised by what it says and where it sits.
function turnRecorded(now, before, turn) {
  const had = (before || []).length;
  const tail = (now || []).slice(had);
  const expected = [{ sender: 'user', message: turn.prompt }, ...(turn.agentMessage ? [{ sender: 'agent', message: turn.agentMessage }] : [])];
  return (now || []).length === had + expected.length
    && tail.every((entry, i) => entry.sender === expected[i].sender && entry.message === expected[i].message);
}

// What a page's folder holds and how long its conversation is, from the page as the SDK projects it - for a caller that reports what it is about to remove (`delete`) or must
// pin views for (`add-to-app`): `fileRows` counts the four rows the maker lays out (the ids the adapter keeps in `bag.rows`) and every other row (`files`); `editable` says the page has a
// source this tool can read and write (a page held as raw files has none); `dataSources` is the page's own tables, or `null` when the SDK does not project the page's configuration -
// "reads no table" and "not known" are different facts, and a caller that pins one view per table must not take the second for the first.
function describeOf(page, id) {
  const editable = typeof page.source === 'string';
  const managedRows = Object.values((page.bag && page.bag.rows) || {}).filter(Boolean).length;
  return {
    pageId: id,
    name: page.name === undefined || page.name === null ? '' : String(page.name),
    editable,
    dataSources: editable ? (Array.isArray(page.dataSources) ? [...page.dataSources] : []) : null,
    fileRows: managedRows + (Array.isArray(page.files) ? page.files.length : 0),
    conversationMessages: Array.isArray(page.conversation) ? page.conversation.length : 0,
  };
}

// The compiled output that a page's change set carries, as text, or undefined when it carries none. The SDK renders the change set as one string and refuses a value that
// holds its boundary, so a line `--changeset_<id>` is a delimiter and nothing else:
//   Content-Type: multipart/mixed;boundary=changeset_<id>
//   --changeset_<id>
//   Content-Type: application/http            the part's own headers, a blank line, then the request: its line and headers, a blank line, and the bytes
//
//   PATCH https://<org>/api/data/v9.0/uxagentprojectfiles(<id>)/filecontent HTTP/1.1
//   x-ms-file-name: page.compiled
//
//   "use strict"; ...
function compiledOutputIn(body) {
  const boundary = typeof body === 'string' && /boundary=(changeset_[^\s;]+)/.exec(body);
  if (!boundary) return undefined;
  for (const part of body.split(`\r\n--${boundary[1]}`)) {
    const request = part.indexOf('\r\n\r\n') + 4;
    const content = part.indexOf('\r\n\r\n', request);
    if (request > 3 && content > 0 && /\r\nx-ms-file-name: page\.compiled(?:\r\n|$)/i.test(part.slice(request, content))) return part.slice(content + 4);
  }
  return undefined;
}

// The fields of a page that an update compares and a settle checks. An absent key and an `undefined` one are the same here, which
// isDeepStrictEqual does not say.
function projectionOf(page) {
  const out = {};
  const put = (key, value) => { if (value !== undefined) out[key] = value; };
  put('source', page.source);
  put('name', page.name);
  put('dataSources', page.dataSources === undefined ? [] : page.dataSources);
  put('model', page.model);
  put('connectorBindings', page.connectorBindings);
  put('actionBindings', page.actionBindings);
  return out;
}

// The text of the first thing the user said in a page's conversation, or undefined: the prompt the page was created with.
const firstUserMessage = (page) => {
  const entry = ((page && page.conversation) || []).find((e) => e && e.sender === 'user');
  return entry && typeof entry.message === 'string' ? entry.message : undefined;
};

module.exports = {
  suppliedButBlank, sourceText, unescapePacName, missingTableOf, holdsWhatWasSent, describeDivergence, genPagesOfSiteMap, entityTablesOfSiteMap, turnRecorded, describeOf, compiledOutputIn, projectionOf, firstUserMessage,
};
