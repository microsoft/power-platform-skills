'use strict';

const { answeredErrorOf, serviceFailure } = require('../../transport/retry-policy.js');

// The SDK's metadata PUT was answered HTTP 400 with
// { "error": { "code": "0x80041103", "message": "The attribute with AttributeId = '<id>' was not found in the MetadataCache.LazyDynamicMetadataCache with version ..." } }.
// The SDK's reads have a select or a cast; only the PUT goes to the bare attribute URL, with the column ID.
function isPrimaryLengthLag(error, table, columnId) {
  if (!table || !columnId || error?.statusCode !== 400 || typeof error.url !== 'string' ||
    !error.url.toLowerCase().replace(/%27/g, "'").endsWith(`/entitydefinitions(${table})/attributes(${columnId})`)) return false;
  const answer = answeredErrorOf(error);
  const named = /^The attribute with AttributeId = '([0-9a-f-]{36})' was not found in the MetadataCache\.LazyDynamicMetadataCache with version\b/i.exec(answer?.message || '');
  return typeof answer?.code === 'string' && answer.code.toLowerCase() === '0x80041103' && named?.[1].toLowerCase() === columnId;
}

async function retryPrimaryLength({ error, logical, tableId, columnId, wait, resend, limit, keep }) {
  if (!isPrimaryLengthLag(error, `logicalname='${logical}'`, columnId)) throw error;
  let last = error;
  for (let i = 0; i < limit && await wait(i); i += 1) {
    try { await resend(); return; } catch (again) {
      if (!isPrimaryLengthLag(again, tableId, columnId)) throw again;
      last = again;
    }
  }
  const remedy = keep() ? 'The next build in this workspace will try again if the column still has the wrong length.' : 'The pending length could not be recorded here; change it in Power Apps.';
  throw serviceFailure(`${last.message}. ${remedy}`, { cause: last });
}

function readLengthReceipts(receipts, spec, owed, askedLength) {
  const persisted = new Set();
  for (const entity of spec?.entities || []) {
    if (askedLength(entity) === undefined) continue;
    const table = entity.schemaName.toLowerCase();
    const debt = receipts.read(table);
    if (!debt) continue;
    persisted.add(table);
    if (!owed.has(table)) owed.set(table, debt);
  }
  return persisted;
}

module.exports = { retryPrimaryLength, readLengthReceipts };
