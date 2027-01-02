'use strict';
// The pages of one list, for the reads of a hosted engine that prove something from the rows that come back (read/saved-app.js,
// teardown/inventory-discover.js): { rows, complete, why, limit? }. THE ONE CHECK of whether a list was read whole. `complete` only when its last page was
// read, every row carries what was asked for, and nothing the answer says of itself contradicts what it holds; else `why` says what stopped it, and
// `rows` are the good ones read till then, which may already prove a point (two apps of one name are two):
//   forbidden, failed   a page was refused (401, 403), or failed in another way
//   partial             a page is no list; a row lacks a column; the page counts other rows than there are, or says there are more and gives no link;
//                       or its link is not the next page of this list (data-plan-reads.js nextPageOf), goes round, or is one the session would refuse -
//                       which is not followed, since following it would end the run
//   limit               there are more pages, or requests, than a reader may take: `limit` is { kind: 'pages' | 'requests', maximum, observed }, `observed`
//                       what it would have taken at least
//
// An answer may count its rows and say whether there are more, e.g. { "@odata.count": 3, "@Microsoft.Dynamics.CRM.morerecords": false, "value": [...] }.
// `@odata.count` is of the whole list, on every page of it.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/count-rows

const { goesOn, runEnded } = require('./sample-row-reads.js');
const { nextPageOf } = require('../../transport/data-plan-reads.js');

const MAX_PAGES = 20;
const whyOf = (status) => (status === 401 || status === 403 ? 'forbidden' : status >= 200 && status < 300 ? 'partial' : 'failed');
/** Takes one request of a budget ({ left, maximum }): null, or the limit it meets. */
const spend = (budget) => {
  if (budget.left > 0) { budget.left -= 1; return null; }
  return { kind: 'requests', maximum: budget.maximum, observed: budget.maximum + 1 };
};
const FREE = () => ({ left: Infinity, maximum: Infinity });

/**
 * @param {object} dataverse the session's client
 * @param {string} path the first page
 * @param {{ budget?: { left: number, maximum: number }, whole?: (row: unknown) => boolean }} [options] `whole`: whether a row carries what was asked for
 */
async function pagesOf(dataverse, path, { budget = FREE(), whole = () => true } = {}) {
  const chain = dataverse.chain();
  const first = chain.apiUrl(path);
  const followed = new Set();
  const rows = [];
  let came = 0;
  let counted; // what the answer says the list holds; NaN when it says so in no way that counts
  const stopped = (why, limit) => ({ rows, complete: false, why, ...(limit ? { limit } : {}) });
  try {
    let link;
    for (let page = 1; ; page += 1) {
      const limit = spend(budget);
      if (limit) return stopped('limit', limit);
      let answer;
      try {
        answer = page === 1 ? await chain.get(path) : await chain.getAbsolute(link);
      } catch (thrown) {
        if (runEnded(thrown)) throw thrown; // a cancellation says nothing about the list
        return stopped(whyOf(thrown && thrown.statusCode));
      }
      const body = answer && answer.status === 200 ? answer.body : null;
      if (!body || !Array.isArray(body.value)) return stopped(whyOf(answer && answer.status));
      came += body.value.length;
      for (const row of body.value) if (row !== null && typeof row === 'object' && whole(row)) rows.push(row);
      const count = body['@odata.count'];
      if (count !== undefined) counted = Number.isSafeInteger(count) && count >= 0 && (counted === undefined || counted === count) ? count : NaN;
      link = body['@odata.nextLink'];
      if (link === undefined) return !goesOn(body) && rows.length === came && (counted === undefined || counted === came) ? { rows, complete: true, why: null } : stopped('partial');
      const next = nextPageOf(first, link);
      if (next === null || followed.has(next) || chain.refusalOf(link) !== null) return stopped('partial');
      if (page === MAX_PAGES) return stopped('limit', { kind: 'pages', maximum: MAX_PAGES, observed: MAX_PAGES + 1 });
      followed.add(next);
    }
  } finally {
    chain.release();
  }
}

/** One row read by its name: { row } (null for a 404: there is none), or { why, limit? } as pagesOf. */
async function rowOf(dataverse, path, { budget = FREE(), whole = () => true } = {}) {
  const limit = spend(budget);
  if (limit) return { why: 'limit', limit };
  let answer;
  try {
    answer = await dataverse.get(path);
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return thrown && thrown.statusCode === 404 ? { row: null } : { why: whyOf(thrown && thrown.statusCode) };
  }
  if (answer && answer.status === 404) return { row: null };
  return answer && answer.status === 200 && whole(answer.body) ? { row: answer.body } : { why: whyOf(answer && answer.status) };
}

module.exports = { pagesOf, rowOf, MAX_PAGES };
