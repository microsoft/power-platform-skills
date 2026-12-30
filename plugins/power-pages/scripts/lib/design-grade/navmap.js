'use strict';

// Navigation map: starting from the home page, follow same-site links (as a given user) and record, for each page, how
// many clicks it is from home, every page it links to, and which of those links sit in the main navigation.

const { runSetup, settle, pathOf, samePath } = require('./flows');

const MAX_PAGES = 30;
const LINK_SCRIPT = `(() => {
  const nav = 'header, nav, [role="navigation"], [role="banner"]';
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  return [...document.querySelectorAll('a[href]')].filter(visible).map((a) => {
    const raw = a.getAttribute('href') || '';
    const section = /^#[^/]/.test(raw) ? raw : null;
    return { href: a.href, section, inNav: !!a.closest(nav), text: (a.innerText || a.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 60) };
  });
})()`;

// Same-site path of a link, or null for other sites, downloads, mail, and in-page anchors.
function sitePath(href, origin) {
  try {
    const u = new URL(href);
    if (u.origin !== origin) return null;
    if (u.hash && u.hash.startsWith('#/')) return u.hash.slice(1).split('?')[0] || '/';
    if (/\.(pdf|zip|png|jpe?g|gif|svg|webp|docx?|xlsx?|csv)$/i.test(u.pathname)) return null;
    return u.pathname.replace(/\/+$/, '') || '/';
  } catch {
    return null;
  }
}

// Lists loaded after the page (for example from a data call) add their links late, so the links are read until they
// stop changing for STABLE_MS, at most LINK_WAIT_MS.
const STABLE_MS = 600;
const LINK_WAIT_MS = 5000;
async function stableLinks(page) {
  const end = Date.now() + LINK_WAIT_MS;
  let links = await page.evaluate(LINK_SCRIPT);
  let since = Date.now();
  while (Date.now() < end && Date.now() - since < STABLE_MS) {
    await page.waitForTimeout(150);
    const next = await page.evaluate(LINK_SCRIPT);
    if (JSON.stringify(next) !== JSON.stringify(links)) { links = next; since = Date.now(); }
  }
  return links;
}

// `openPage()` returns a new page in a context set up for the crawl; `setup` steps switch to the user after each load.
async function crawlSite({ openPage, baseUrl, setup = [], start = '/', max = MAX_PAGES, signal }) {
  const origin = new URL(baseUrl).origin;
  const pages = {};
  const queue = [[start, 0]];
  const seen = new Set([start]);
  const page = await openPage();
  try {
    while (queue.length && Object.keys(pages).length < max) {
      signal?.throwIfAborted();
      const [path, depth] = queue.shift();
      const record = { path, depth, links: [], nav: [], error: null };
      pages[path] = record;
      try {
        await page.goto(`${baseUrl}${path}`, { waitUntil: 'load', timeout: 15000 });
        await settle(page, 300);
        // A failed user switch leaves the default user's page; its links must not be recorded as this user's.
        const switched = await runSetup(page, setup, { baseUrl, ms: 200, returnTo: path });
        if (!switched.ok) throw new Error(`user setup failed: ${switched.error}`);
        const landed = pathOf(page.url());
        if (landed && !samePath(landed, path)) record.redirectedTo = landed;
        const links = await stableLinks(page);
        for (const l of links) {
          // A menu link to a section of the same page (for example "How it works" -> #how-it-works) is a menu item too:
          // it is keyed by the section alone, so the same link on every page compares equal. It is not a page to crawl.
          if (l.section) {
            if (l.inNav && !record.nav.includes(l.section)) record.nav.push(l.section);
            continue;
          }
          const p = sitePath(l.href, origin);
          if (!p || p === path) continue;
          if (!record.links.includes(p)) record.links.push(p);
          if (l.inNav && !record.nav.includes(p)) record.nav.push(p);
          if (!seen.has(p)) { seen.add(p); queue.push([p, depth + 1]); }
        }
        record.links.sort();
        record.nav.sort();
      } catch (error) {
        record.error = String(error.message || error).split('\n')[0].slice(0, 200);
      }
    }
  } finally {
    await page.close();
  }
  return { start, pages, truncated: queue.length > 0, limit: max };
}

// A segment holds a record id when it has a digit, unless it is a lowercase word with a short number, the way static
// pages are numbered (step-1, page2, v2). So /cases/CS-1042, /cases/1042 and a GUID are records; /apply/step-2 is not.
const STATIC_NUMBERED = /^[a-z]+(?:-[a-z]+)*-?\d{1,2}$/;
const isRecordId = (seg) => /\d/.test(seg) && !STATIC_NUMBERED.test(seg);

// The route a path is an example of: segments that hold a record id become ":id", so /cases/CS-1042 and
// /cases/CS-1051/notes are /cases/:id and /cases/:id/notes.
function routeShape(path) {
  return String(path).split('?')[0].split('/').map((seg) => (isRecordId(seg) ? ':id' : seg)).join('/');
}

module.exports = { crawlSite, sitePath, routeShape, MAX_PAGES };
