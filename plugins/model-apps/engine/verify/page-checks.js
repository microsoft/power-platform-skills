'use strict';
// Pages.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { normalizePageSource } = require('../contract/app-spec.js');
const { resolveExistingFormId } = require('../features/forms/form-lookup.js');
const { describePageRefLocations } = require('../features/pages/pageref-resolver.js');
const { formEmbedsOfPage } = require('../contract/form-page-embeds.js');
const { verifyFormPageEmbed } = require('../features/app/form-page-embeds.js');
const { once } = require('./check-plan.js');
const { boundFormAbsent } = require('./binding-identity.js');
const { subareaHasGenPage, appShellReferencesPage } = require('./app-shell.js');

/**
 * Pages.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerPages(ctx) {
  const { spec, read, plan, formIdentity, readBoundFormId, recordedOf, readFormXml, sitemapXml } = ctx;
  const { extractNavTargets, strayPageRefs } = ctx.ports.pageRefs;

  // Pages (design section 13.1). Match BY ID against three authorities - IDENTITY (manifest), EXISTENCE
  // (env-wide id set), MEMBERSHIP (app sitemap ids). Reader must supply sitemapPageIds(),
  // existenceIds(), manifest(), and pageCode(id) when any page has nav. Fail-closed:
  // reader-incapacity OR an absent/uncorrelatable manifest on a page-bearing spec -> unableToRun
  // (NOT "every page missing" - without an id correlation we cannot tell what is there vs. absent).
  const implementedPages = (spec.pages || []).filter((p) => { const s = normalizePageSource(p); return s && s.kind === 'tsx' && s.codeFile; });
  const hasNavPages = implementedPages.some((p) => (p.navigatesTo || []).length > 0);
  // Reader-incapacity: required methods absent -> cannot run, distinct from pages being absent in live.
  let unableToRun = !!(implementedPages.length && (
    typeof read.sitemapPageIds !== 'function' ||
    typeof read.existenceIds !== 'function' ||
    typeof read.manifest !== 'function'
  )) || !!(hasNavPages && typeof read.pageCode !== 'function');
  // Build key->id from the manifest (IDENTITY authority). A spec page's own pageId (edit-snapshot)
  // OUTRANKS the manifest entry for the same key - use idOf() consistently.
  const pageIdOf = (man) => {
    const idByKey = new Map(
      ((man && man.pages) || [])
        .filter((p) => p && p.key && p.pageId)
        .map((p) => [p.key, p.pageId]),
    );
    // idOf: spec pageId first (highest authority), then manifest key->id.
    return (p) => p.pageId || idByKey.get(p.key || p.name);
  };
  // The page checks' slow reads, made in the order the checks have always made them: the three authorities
  // (one is the environment's page listing) and then the code of the pages whose navigation is checked,
  // which a reader that can (`pageCodes`) reads a few at a time instead of one after another. One memo, so
  // the early start below and the check share the same reads. It never throws: a failed read is handed to the
  // pages check, which throws it in its own place in the report - the read is no longer made at that point,
  // and the error that ends the pass must not depend on when it was.
  const pageReads = once(async () => {
    try {
      const sitemapIds = new Set((await read.sitemapPageIds()).map((id) => String(id).toLowerCase()));
      const existenceIds = new Set((await read.existenceIds()).map((id) => String(id).toLowerCase()));
      const man = await read.manifest();
      let codes = null;
      if (typeof read.pageCodes === 'function') {
        // Only pages the checks below will read: deployed, in this app, with navigation to check - once
        // each, in spec order. A page that ends up unresolved here is simply asked for by itself later.
        const idOf = pageIdOf(man);
        const wanted = [];
        const seen = new Set();
        for (const p of implementedPages) {
          const id = idOf(p);
          const key = id ? String(id).toLowerCase() : '';
          if (!key || !(p.navigatesTo || []).length || seen.has(key)) continue;
          if (!existenceIds.has(key) || !sitemapIds.has(key)) continue;
          seen.add(key);
          wanted.push(id);
        }
        // One page is the one-page download, which pageCode already is.
        if (wanted.length > 1) {
          try { codes = await read.pageCodes(wanted); } catch { codes = null; }
        }
      }
      return { sitemapIds, existenceIds, man, codes };
    } catch (error) {
      return { error };
    }
  });
  // Why a page placed on a form is not shown as the spec declares it ('' when every form that embeds it shows it): each form is resolved by the
  // identity the build uses and read as deployed, then held to its embed (form-page-embeds.js verifyFormPageEmbed). Fail closed: a page no
  // form embeds, a form that cannot be resolved or read, or an embed that is not as declared is a miss. Answers { problem, unknown }:
  // `unknown` lists the embeds of a declared form whose managed binding is not settled (formIdentity) - which row is that form is not
  // known, so its embed is not compared, and the forms after it still are (a known-bad embed is never hidden behind an unknown one).
  // Validation and the build refuse a page on a declared form today; this only keeps such a spec from being passed on a namesake.
  const formEmbedProblem = async (p, id) => {
    const embeds = formEmbedsOfPage(spec, p);
    const unknown = [];
    if (!embeds.length) return { problem: 'no form embeds it', unknown };
    for (const { form, embed } of embeds) {
      const name = form.name || `${form.entity} form`;
      const entity = String(form.entity || '').toLowerCase();
      const who = formIdentity(form);
      if (who && who.open) { unknown.push(`form '${name}': ${who.open}; the declared embed was not compared`); continue; }
      if (who && who.conflict) return { problem: `form '${name}': ${who.conflict}`, unknown };
      let formId = null;
      if (who) {
        try { formId = await readBoundFormId(form, who); } catch (e) { return { problem: `form '${name}': ${e.message}`, unknown }; }
        if (!formId) return { problem: `form '${name}': ${boundFormAbsent(who)}`, unknown };
      } else {
        try { formId = await resolveExistingFormId(read, { entityLogicalName: entity, name, formType: form.formType, formId: form.formId }, { recorded: recordedOf('form', form) }); } catch { formId = null; }
        if (!formId) return { problem: `form '${name}' is not found`, unknown };
      }
      let xml = null;
      try { xml = await readFormXml(entity, formId); } catch { xml = null; }
      const verdict = verifyFormPageEmbed(xml, embed, id);
      if (!verdict.ok) return { problem: `form '${name}' does not show it as declared (${verdict.reason})`, unknown };
    }
    return { problem: '', unknown };
  };
  const pagesCheck = plan.section(async ({ add, unverified }) => {
  const xml = await sitemapXml();
  if (implementedPages.length) {
    if (unableToRun) {
      // Reader is missing required page-authority methods - add a sentinel check and skip the loop.
      add('page-verify', 'pages', false, 'the verify reader cannot read existence / membership / manifest (unable to run)');
    } else {
      // ONE cached snapshot of each authority (never re-query per page). Throws from
      // sitemapPageIds/existenceIds propagate out of verifySpec; the build gate's try/catch converts them
      // to a non-zero exit (design section 13.1). The caller that constructed the reader bears fail-closed responsibility.
      // The pass stops waiting for these reads once a check listed before this one has failed (see makeCheckPlan's
      // unlessFailed): whatever this check would go on to report cannot change what the pass throws then. A failure
      // in a check listed after this one does not end the wait - this check's own failure outranks it.
      const reads = await plan.unlessFailed(pageReads(), pagesCheck);
      if (reads === plan.abandoned) return;
      if (reads.error) throw reads.error;
      const { sitemapIds, existenceIds, man, codes } = reads;
      const idOf = pageIdOf(man);
      // The code `pageCodes` already fetched, else that one page's own download.
      const pageCodeOf = async (id) => {
        const got = codes && codes.get(String(id).toLowerCase());
        if (!got) return read.pageCode(id);
        if ('error' in got) throw got.error;
        return got.code;
      };
      // If NO implemented page can be given an id (manifest empty/absent AND no spec pageIds),
      // the verifier cannot correlate spec pages to live ids -> unableToRun (page-identity), NOT N misses.
      const resolvable = implementedPages.filter((p) => !!idOf(p));
      if (resolvable.length === 0) {
        unableToRun = true;
        add('page-verify', 'pages', false, 'the page manifest is missing/empty/uncorrelatable \u2014 cannot map any spec page to a deployed id (page-identity)');
      } else {
        // specIds tracks which live ids are accounted for by spec pages (for set-equality below).
        const specIds = new Set();
        for (const p of implementedPages) {
          const key = p.key || p.name;
          const id = idOf(p);
          if (!id) {
            // Partially-resolvable manifest: some pages have ids, this one doesn't - emit a specific miss.
            add('page', p.name, false, 'no manifest/spec id for this page (page-identity)');
            continue;
          }
          specIds.add(String(id).toLowerCase());
          // page present <=> id in existenceIds (deployed env-wide) AND id in sitemapIds (placed in this app).
          // Both conditions required: existence alone doesn't mean the page belongs to this app.
          // A page placed on a form (placement 'form') has no sitemap entry: the form that embeds it places it, so it is present when it
          // exists, the app's navigation does not hold it, and every form the spec embeds it on shows it as declared (formEmbedProblem). A form
          // page found in the navigation is a miss that names the placement; it stays among the ids the spec declares, so it is not also an
          // extra page. Every other page is judged as before - and when a form also declares an embed of it (a page both in the navigation and
          // on a form), that form is held to the embed too, once the sitemap entry is there. A page no form declares reads no form.
          const lid = String(id).toLowerCase();
          const exists = existenceIds.has(lid);
          const inSitemap = sitemapIds.has(lid);
          let problem = '';
          let unknown = [];
          if (p.placement === 'form') {
            if (exists) {
              if (inSitemap) problem = 'it is in the app\'s navigation, but the spec places it on a form only';
              else ({ problem, unknown } = await formEmbedProblem(p, id));
            }
          } else if (exists && inSitemap && formEmbedsOfPage(spec, p).length) {
            ({ problem, unknown } = await formEmbedProblem(p, id));
          }
          const present = exists && (p.placement === 'form' || inSitemap) && !problem;
          // An embed whose form cannot be identified leaves the page neither passed nor failed: no `page` check, the reason listed instead.
          // What does not depend on that form (its navigation entry, its code) is still checked.
          for (const u of unknown) unverified.push(`page:${p.name} (${u})`);
          if (!(present && unknown.length)) add('page', p.name, present, problem);
          if (!present) continue;
          // page-subarea: verify the sitemap XML specifically carries a GenPageId="<id>" binding.
          // Only emitted when the appShell references this page key (headless pages have no subarea to verify).
          if (appShellReferencesPage(spec, key)) add('page-subarea', p.name, subareaHasGenPage(xml, id));
          const nav = p.navigatesTo || [];
          if (!nav.length) continue;
          let code;
          try {
            // Download THAT page's code by id (not all pages) - the real reader caches per id.
            code = (await pageCodeOf(id)) || '';
          } catch (e) {
            // A single page's download blip is a specific verifiable miss, not reader-incapacity.
            add('page-code', p.name, false, String((e && e.message) || e));
            continue;
          }
          // THE SINGLE STRUCTURAL ORACLE: parse the deployed page's real navigateTo call sites.
          // A decoy id in a comment, a stale GUID, or a dynamic pageId all FAIL.
          const targets = extractNavTargets(code);
          // No residual/malformed PAGEREF_ in deployed code means the resolve+upload step ran on this page. A token that no call accounts for
          // is read as well (strayPageRefs): the lexer can hide a call - and so its token - behind a misread, which the targets alone miss.
          const strays = strayPageRefs(code);
          add('page-no-pageref', p.name, !targets.some((t) => t.kind === 'pageref' || t.kind === 'pageref-malformed') && strays.length === 0, strays.length ? describePageRefLocations(strays) : '');
          // Every declared nav edge must resolve to the ACTUAL target's deployed id at a REAL call site. A literal at or after a place the
          // lexer reads by guess is not one: it may be text read as code (see the trust frontier in pageref-resolver.js).
          const navLiteralIds = new Set(targets.filter((t) => t.kind === 'literal' && !t.afterFrontier).map((t) => String(t.pageId).toLowerCase()));
          for (const edge of nav) {
            // Target id via the same resolution order (spec pageId > manifest) for nav targets.
            const targetPage = (spec.pages || []).find((pp) => (pp.key || pp.name) === edge.targetKey);
            const targetId = targetPage ? idOf(targetPage) : undefined;
            add('page-nav', `${p.name} -> ${edge.targetKey}`, !!targetId && navLiteralIds.has(String(targetId).toLowerCase()));
          }
        }
        // Set-equality: a live sitemap page not mapped by any spec page's id -> page-extra.
        // The deployed app has a page the spec doesn't declare - surface it rather than silently ignore.
        for (const liveId of sitemapIds) {
          if (!specIds.has(liveId)) add('page-extra', liveId, false, 'a sitemap page not declared in the spec');
        }
      }
    }
  }
  });
  if (implementedPages.length && !unableToRun) plan.early(pageReads, pagesCheck);
  return { unableToRunNow: () => unableToRun };
}

module.exports = { registerPages };
