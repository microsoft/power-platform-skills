'use strict';
// An `answer` for helpers/memory-budget.js measure(): each collection read whose URL a pattern matches is answered as `pages` pages,
// each of the first `pages - 1` holding `rows` made-up rows (`filler(i, n)`, row i of page n: rows no spec names) and the last holding
// every row the fake answered. Each page's made-up rows are its own (a filler names the page in each id), so a reader that kept every
// distinct row it read would grow with the pages. The command reads a list as long as a large environment's, and its result is still
// the one the fake's own rows give: the same output as a run answered whole, with `pages - 1` more GETs for each read answered so.
// The link of page n is the read's URL with `&$skiptoken=mp<n>` after it, absolute, as the service answers it.

const SKIP = /&\$skiptoken=mp(\d+)$/;

const parsed = (answer) => (typeof answer.body === 'string' ? JSON.parse(answer.body) : answer.body);

/**
 * @param {Array<{ pattern: RegExp, filler: (i: number, page: number) => object }>} reads
 * @param {{ pages: number, rows: number }} size
 * @returns {{ answer: Function, split: Map<RegExp, number> }} `split` counts the reads of each pattern answered as pages
 */
function manyPages(reads, { pages, rows }) {
  const split = new Map(reads.map((r) => [r.pattern, 0]));
  // A page of made-up rows, built when it is asked for: the fake runs in the test's process, outside the measured heap.
  const fillerPage = (read, url, n) => {
    const value = JSON.stringify(Array.from({ length: rows }, (_, i) => read.filler(i, n)));
    return `{"value":${value},"@odata.nextLink":${JSON.stringify(`${url}&$skiptoken=mp${n + 1}`)}}`;
  };
  const json = { 'content-type': 'application/json' };
  const answer = async (request, org) => {
    if (request.method !== 'GET') return undefined;
    const at = SKIP.exec(request.url);
    const base = at ? request.url.slice(0, at.index) : request.url;
    const read = reads.find((r) => r.pattern.test(base));
    if (!read) return undefined;
    const n = at ? Number(at[1]) : 1;
    if (n < pages) {
      if (n === 1) {
        // The first page: only a read the fake answers as a list is answered in pages.
        const whole = await org.request(request);
        const body = parsed(whole);
        if (whole.statusCode !== 200 || !body || !Array.isArray(body.value)) return whole;
        split.set(read.pattern, split.get(read.pattern) + 1);
      }
      return { statusCode: 200, headers: json, body: fillerPage(read, base, n) };
    }
    const whole = await org.request({ ...request, url: base });
    return { statusCode: whole.statusCode, headers: json, body: { value: parsed(whole).value } };
  };
  return { answer, split };
}

module.exports = { manyPages };
