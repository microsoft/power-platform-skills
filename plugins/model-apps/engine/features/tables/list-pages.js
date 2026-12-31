'use strict';
// The pages of one list, for the reads of a hosted engine that prove something from the rows that come back (read/saved-app.js,
// teardown/inventory-discover.js): { rows, complete, why }. `complete` only when its last page was read; else `why` says what stopped it, and
// `rows` are those read till then, which may already prove a point (two apps of one name are two):
//   forbidden, failed   a page was refused (401, 403), or failed in another way
//   partial             a page is no list, or its link is not the next page of this list (data-plan-reads.js nextPageOf), goes round, or is one the
//                       session would refuse - which is not followed, since following it would end the run
//   limit               there are more pages, or requests, than a reader may take
const { goesOn, runEnded } = require('./sample-row-reads.js');
const { nextPageOf } = require('../../transport/data-plan-reads.js');

const MAX_PAGES = 20;
const whyOf = (status) => (status === 401 || status === 403 ? 'forbidden' : status >= 200 && status < 300 ? 'partial' : 'failed');

/** @param {object} dataverse the session's client @param {string} path the first page @param {{ left: number }} [budget] the requests left */
async function pagesOf(dataverse, path, budget = { left: Infinity }) {
  const chain = dataverse.chain();
  const first = chain.apiUrl(path);
  const followed = new Set();
  const rows = [];
  const stopped = (why) => ({ rows, complete: false, why });
  try {
    let link;
    for (let page = 1; ; page += 1) {
      if (budget.left <= 0) return stopped('limit');
      budget.left -= 1;
      let answer;
      try {
        answer = page === 1 ? await chain.get(path) : await chain.getAbsolute(link);
      } catch (thrown) {
        if (runEnded(thrown)) throw thrown; // a cancellation says nothing about the list
        return stopped(whyOf(thrown && thrown.statusCode));
      }
      const body = answer && answer.status === 200 ? answer.body : null;
      if (!body || !Array.isArray(body.value)) return stopped(whyOf(answer && answer.status));
      rows.push(...body.value);
      link = body['@odata.nextLink'];
      if (link === undefined) return goesOn(body) ? stopped('partial') : { rows, complete: true, why: null };
      const next = nextPageOf(first, link);
      if (next === null || followed.has(next) || chain.refusalOf(link) !== null) return stopped('partial');
      if (page === MAX_PAGES) return stopped('limit');
      followed.add(next);
    }
  } finally {
    chain.release();
  }
}

/** One row read by its name: { row } (null for a 404: there is none), or { why }. */
async function rowOf(dataverse, path, budget = { left: Infinity }) {
  if (budget.left <= 0) return { why: 'limit' };
  budget.left -= 1;
  let answer;
  try {
    answer = await dataverse.get(path);
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return thrown && thrown.statusCode === 404 ? { row: null } : { why: whyOf(thrown && thrown.statusCode) };
  }
  if (answer && answer.status === 404) return { row: null };
  return answer && answer.status === 200 && answer.body !== null && typeof answer.body === 'object' && !Array.isArray(answer.body) ? { row: answer.body } : { why: whyOf(answer && answer.status) };
}

module.exports = { pagesOf, rowOf, MAX_PAGES };
