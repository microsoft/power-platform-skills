'use strict';
// Whether the SAVED FormXML of a systemform is its PUBLISHED one, when the two reads carry the labels of different languages.
//
// verify reads a dashboard's tiles through the SDK, whose read is the saved layer (RetrieveUnpublished), and checks them only when that layer
// IS the dashboard users see: the published row's FormXML (verify-model-app.js, readerFor -> dashboardComponents). That comparison used to be
// the two texts, byte for byte, and the two reads do not carry the same languages. Measured live, in an organization whose base language is
// 1033 and which has Spanish (3082) provisioned too, on a dashboard nothing had written since its build created and published it, a cell read:
//   published (a plain read of the row)  <cell id="{...}" colspan="1" rowspan="1" showlabel="true"><labels><label description="By Priority" languagecode="1033" /></labels><control ...
//   saved (RetrieveUnpublished)          <cell id="{...}" colspan="1" rowspan="1" showlabel="true"><labels><label description="By Priority" languagecode="1033" /><label description="Work Orders" languagecode="3082" /></labels><control ...
// - a 3082 label in each of its four cells, in the saved read only, and nothing else: without them the saved read was the published FormXML
// exactly. Compared as text, every dashboard of such an organization was "not published", and the jobs whose surface it is failed with it.
// A form's published read does the same: it carries fewer languages than the form stores (verify-spec.js, "A language the form's read does not
// carry"; AGENTS.md). See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
//
// THE RULE. Two equal texts are the same document, as they always were, and nothing is parsed. Otherwise each must be ONE well-formed XML
// document, read by the plugin's strict XML reader (strict-xml.js); a read that is not one is a difference - the verdict the texts gave before.
// The languages the published read CARRIES are the ones its labels name, anywhere in it. A label of the saved read in any other language is one
// the published read could not show, so it is set aside: its own `<label ... />` tag and nothing else, and only a label the platform writes -
// an empty `<label>` of a `<labels>` element whose `languagecode` is a valid LCID (normalizeLanguageCode). Everything that is left is compared as
// text, byte for byte, as before: a tile, a cell, any element, attribute or text, and a label in a language the published read carries - added,
// removed or changed - is a change. A published read that carries no language at all sets nothing aside: it does not say which one it shows.
//
// What this cannot see is a change to a label in a language the published read does not carry (a translation saved and not published): no read
// verify makes shows it, and it changes nothing verify proves of a dashboard - its tiles' tables, views and charts.
//
// THE ROW'S OWN VERSION. The rule above reads two texts, and a text is a PROJECTION for its reader. Measured live in the same organization, for a
// user whose own language (usersettings.uilanguageid) is the second one, 3082, on a dashboard nothing had written since its publish, the published
// read carried BOTH languages, the user's own first, and the saved read the stored order, base language first - in every cell:
//   published  <labels><label description="Customers" languagecode="3082" /><label description="Gold Customers" languagecode="1033" /></labels>
//   saved      <labels><label description="Gold Customers" languagecode="1033" /><label description="Work Orders" languagecode="3082" /></labels>
// (the other three cells differ in that order alone). Both languages are carried, so none is set aside, and the texts differ in an order and in one
// caption's wording: "not published", for that user, on a dashboard that is. No rule over the two texts can say which of two captions is "the"
// caption - the published reads of forms nobody had edited differed between the two users the same way - but the platform's version tokens say
// something the texts cannot. The published row and the saved read each answer an `@odata.etag`, the SAME token after a publish,
// whoever reads; a write to the saved layer moves its token and not the row's, even a write that puts the content back (measured: four writes, four
// new tokens, the row's unmoved; a publish moved both to one new token). That the saved layer's token moves with each write says nothing about
// whether a write is guarded by it, and equal tokens cannot say when the saved layer last changed. The same token is not the same content: an app's publish (`<appmodules>`)
// makes a dashboard's two tokens one WITHOUT copying its saved layer (live-verified: after a saved-only edit and the app's publish, the plain read
// still answered the old FormXML, at the saved read's token). So when `versions` says the two reads answer the same token, only what the reader's
// projection rewords is set aside: every caption but those in the ORGANIZATION's base language (`baseLanguage`, organizations.languagecode - the
// caller's to read, never inferred from either text: a saved text can drop or reorder its base captions). The base captions - which the
// second-language user's published read shows as stored - and a tile, a cell, an element, an attribute, any text and a comment are still
// compared byte for byte, so a base caption saved and not published is a change at any token, removed or not. With no valid `baseLanguage` nothing
// more is set aside: the reads differ. That is only for a published read that carries MORE THAN ONE language, which is what the platform gives a user
// whose own language is not the base one (the user's own and the base): the rule above is premised on one language set whoever reads, and this is
// for a read where that premise fails. With another token, with none, or for a published read of one language - the base-language user's - the
// texts decide as above, and the earlier results are as they were by construction: relative to the text rule this only adds a way for two reads
// to be the same dashboard, never a way to differ. (Relative to the same-token rule before it, which set aside every caption, a base caption that
// differs at the same token is now a difference.)
//
// THE LIMIT of the same token: it cannot prove a TRANSLATED caption is published. After a saved-only edit of a caption in a language other than the
// base one and an app's publish, the two reads answer one token and differ only in that caption - exactly as a published dashboard read through
// another user's projection does - so the change is set aside. Only the base-language captions are checked at the same token.
// See https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
const { readXmlElements } = require('../codec/strict-xml.js');
const { normalizeLanguageCode } = require('../contract/app-spec.js');

const isLabel = (name) => name === 'label';
// A caption is a <label> of a <labels> element (`path` is the names of its ancestors, so its parent is the last of them). A <label> anywhere else -
// a control's parameter, say - is not one, and is compared like any other element.
const isCaption = (element) => element.path === 'labels' || element.path.endsWith('/labels');
const languageOf = (caption) => normalizeLanguageCode(caption.attrs.languagecode);
// The token is opaque text (W/"7067996"): equal or not, never parsed or ordered. A read that answers none, or an empty one, has no word to give.
const sameVersion = (versions) => !!versions && typeof versions.published === 'string' && versions.published !== '' && versions.published === versions.saved;

// The captions of one FormXML, each with where it is in the text, or null when the text is not one well-formed XML document.
function captionsOf(xml) {
  const read = readXmlElements(xml, isLabel, { spans: true });
  return read.ok ? read.elements.filter(isCaption) : null;
}

// `xml` without its captions in a language `carried` does not hold. Only an empty-element tag (`<label ... />`) is taken out: the strict reader refuses
// a "<" inside an attribute value, so a caption whose span holds no "<" after its own is one tag, with no content and no end tag.
function withoutCaptionsOutside(xml, captions, carried) {
  let out = '';
  let at = 0;
  for (const caption of captions) {
    const lcid = languageOf(caption);
    if (lcid === null || carried.has(lcid)) continue;
    const inner = xml.indexOf('<', caption.start + 1);
    if (inner !== -1 && inner < caption.end) continue;
    out += xml.slice(at, caption.start);
    at = caption.end;
  }
  return out + xml.slice(at);
}

/**
 * Whether `saved` (a systemform's FormXML as RetrieveUnpublished answers it) is `published` (the FormXML a plain read of the row answers), in the
 * languages the published read carries - or, when the published read carries more than one language and `versions` says the two reads answer the
 * same `@odata.etag`, with every caption but those in `baseLanguage` (the organization's base language) set aside too.
 *
 *   sameFormXmlAcrossLayers('<form>...<labels><label description="Open" languagecode="1033" /></labels>...</form>',
 *                           '<form>...<labels><label description="Open" languagecode="1033" /><label description="Abierto" languagecode="3082" /></labels>...</form>')
 *     -> true   (the published read carries 1033 alone, so the 3082 caption is set aside)
 *
 *   sameFormXmlAcrossLayers('<form>...<labels><label description="Abiertos" languagecode="3082" /><label description="Open" languagecode="1033" /></labels>...</form>',
 *                           '<form>...<labels><label description="Open" languagecode="1033" /><label description="Abierto" languagecode="3082" /></labels>...</form>',
 *                           { published: 'W/"1001"', saved: 'W/"1001"' }, 1033)
 *     -> true   (both languages are carried and the 3082 captions differ, but it is one row at one version, read by a 3082 user)
 *
 * @param {*} published the published read's FormXML
 * @param {*} saved the saved read's FormXML
 * @param {{ published: *, saved: * }} [versions] the `@odata.etag` of the published row and of the saved read
 * @param {*} [baseLanguage] the organization's base language (LCID); without a valid one the same token excuses nothing (needsBaseLanguage)
 * @returns {boolean} false for anything that is not text, and for a text that is not one well-formed XML document unless the two are equal
 */
function sameFormXmlAcrossLayers(published, saved, versions, baseLanguage) {
  return baseVerdict(published, saved, textVerdict(published, saved, versions), baseLanguage);
}

// The same token, which an app's publish also gives a dashboard it did not copy: only the captions in the organization's base language are kept,
// from both reads, and compared. A caption that cannot be taken out (one with content or an end tag, or with no valid language) stays in the text,
// so it is a change.
function baseVerdict(published, saved, verdict, baseLanguage) {
  if (typeof verdict === 'boolean') return verdict;
  const base = normalizeLanguageCode(baseLanguage);
  if (base === null) return false;
  const kept = new Set([base]);
  return withoutCaptionsOutside(published, verdict.publishedCaptions, kept) === withoutCaptionsOutside(saved, verdict.savedCaptions, kept);
}

// Whether sameFormXmlAcrossLayers needs `baseLanguage` for these reads: the texts differ, the published read carries more than one language and the
// two answer the same token. Only then does a caller read the organization's base language, so no other comparison costs a request.
const needsBaseLanguage = (published, saved, versions) => typeof textVerdict(published, saved, versions) !== 'boolean';

// sameFormXmlAcrossLayers with the base language asked of `baseLanguage()` (a promise of an LCID, or of null) only when needsBaseLanguage says so:
// then a promise of the verdict; otherwise the verdict itself, so a caller that does not wait on a boolean runs as it did before the base was read.
function sameDashboardLayers(published, saved, versions, baseLanguage) {
  const [theirs, mine] = withoutAgreed(published, saved);
  const verdict = textVerdict(theirs, mine, versions);
  return typeof verdict === 'boolean' ? verdict : Promise.resolve(baseLanguage()).then((base) => baseVerdict(theirs, mine, verdict, base));
}

// What to say beside "publish it" of two reads that are not the same, as `{ hint }`, or `{}`. At one version, where captions alone differ and there are some in
// more than one language, that can be a caption saved and not published, or what this account is shown. Live, for a reader of 1033 where the base is 1031, after
// the dashboard's own publish, and no further publish changes it:
//   saved      <labels><label description="Items" languagecode="1031" /><label description="List" languagecode="1033" /></labels>
//   published  <labels><label description="List" languagecode="1033" /></labels>
function publishHint(published, saved, versions) {
  const [theirs, ours] = [captionsOf(published), captionsOf(saved)];
  const none = new Set();
  if (!sameVersion(versions) || !theirs || !ours || new Set([...theirs, ...ours].map(languageOf)).size < 2 || withoutCaptionsOutside(published, theirs, none) !== withoutCaptionsOutside(saved, ours, none)) return {};
  return { hint: 'Only its captions differ. If it is published already and verify still says this, this account is not shown every caption: run verify as a user who reads the language the app is built in' };
}

// The verdict of the texts as the rule above gives it, or - at the same token, for a published read of more than one language - the two reads'
// captions, for the base-language comparison to decide.
function textVerdict(published, saved, versions) {
  if (typeof published !== 'string' || typeof saved !== 'string') return false;
  if (published === saved) return true;
  const publishedCaptions = captionsOf(published);
  const savedCaptions = captionsOf(saved);
  if (!publishedCaptions || !savedCaptions) return false;
  const carried = new Set(publishedCaptions.map(languageOf).filter((lcid) => lcid !== null));
  if (!carried.size) return false;
  // A read of one language is the base-language user's, and the texts alone decide it at any version; the token is for a published read that carries
  // more than one language (the second-language user's), where the texts cannot. Set aside from both reads, as the rule says - the published read
  // has, by what `carried` is, no caption in another language to set aside.
  if (carried.size < 2 || !sameVersion(versions)) return withoutCaptionsOutside(published, publishedCaptions, carried) === withoutCaptionsOutside(saved, savedCaptions, carried);
  // At the same token nothing is set aside before the base is known: a language only the saved read holds may BE the organization's base (a base
  // caption added and not published), so it is the base comparison that decides. A difference outside the captions decides first, with no request.
  const none = new Set();
  if (withoutCaptionsOutside(published, publishedCaptions, none) !== withoutCaptionsOutside(saved, savedCaptions, none)) return false;
  return { publishedCaptions, savedCaptions };
}

// The captions of one FormXML and, for each <labels> element that holds a caption of a valid language, the languages its captions are in; null when
// the text is not one well-formed XML document. The reader answers elements in the order their start tags are in the text, so the <labels> elements
// still open at a caption are the ones whose span has not ended before it, and the innermost of them is the caption's parent.
function captionSetsOf(xml) {
  const read = readXmlElements(xml, (name) => name === 'label' || name === 'labels', { spans: true });
  if (!read.ok) return null;
  const captions = [];
  const sets = [];
  const open = [];
  for (const element of read.elements) {
    while (open.length && open[open.length - 1].end <= element.start) open.pop();
    if (element.name === 'labels') {
      const set = { end: element.end, languages: new Set() };
      sets.push(set);
      open.push(set);
      continue;
    }
    if (!isCaption(element)) continue;
    captions.push(element);
    const lcid = languageOf(element);
    if (lcid !== null && open.length) open[open.length - 1].languages.add(lcid);
  }
  return { captions, sets: sets.filter((s) => s.languages.size > 0) };
}

/**
 * A systemform's SAVED FormXML as the build compares it with the PUBLISHED one (engine/managed/systemform-published.js), with the captions the published read
 * cannot carry set aside. Unlike sameFormXmlAcrossLayers this is a function of the saved text and of the languages the published read carries, and
 * the PUBLISHED text is never changed: a managed group records the hash of this text as what its publish must put live (`publication.desiredSha256`),
 * often before the row has any published layer (a create), and a later read must hash the published text to that same value.
 *
 * Measured live, in an organization with a second language (3082) provisioned beside its base one (1033), the saved read of every form and dashboard
 * carries a 3082 caption beside the 1033 one on SOME of its <labels> elements - those whose field, view or sub-grid has a name in that language - and
 * the published read carries none, nothing else differing; e.g. a form's cell:
 *   saved      <labels><label description="Site Name" languagecode="1033" /><label description="Site Name" languagecode="3082" /></labels>
 *   published  <labels><label description="Site Name" languagecode="1033" /></labels>
 * Compared as text, no publish of a form or dashboard in such an organization could ever be confirmed.
 *
 * THE RULE. A caption of the saved text is set aside - its own empty-element `<label ... />` tag and nothing else - only when its language (a valid
 * LCID, normalizeLanguageCode) is BOTH:
 *   - not on every <labels> element of the saved text that holds a caption: the base language is on every one (the platform keeps a label of it on
 *     each), so a language on only some is a translation the platform or a maker added, never the one every reader is shown; and
 *   - carried by no caption of the published read (`published` null: the row has no published layer, so none is).
 * Everything else is compared byte for byte as before, so a language both layers carry is always compared: a caption of it added, removed or changed
 * is a difference, as is anything that is not a caption. A text that is not one well-formed document, or a saved text where no language is on every
 * <labels> element, sets nothing aside. In an organization of one language nothing is ever set aside, and the text is returned unchanged.
 *
 * NOT COMPARED, by this rule: a caption (a form's, a dashboard's tab, section or cell label) in a language the published read does not return and that
 * is not on every label of the saved form - so a change only to such a translation is neither seen as unpublished nor stops a publish as drift.
 * A saved form that carries a second language on EVERY label, or a published read in more than one language (a user whose own language is not the
 * base one), sets nothing aside the other read lacks, so its publish stays unconfirmed: fail closed, as before.
 *
 * This is the PUBLICATION VIEW - the saved layer as the saved/published comparison sees it (the layer readers' savedSha256 and a managed group's
 * `publication.desiredSha256`) - and nothing else. It certifies no content, and no proof is made of it. A declared DASHBOARD's proof that its saved
 * row is what the build sent (dashboard-reconcile.js proveDashboard) holds the row as read, every caption in every language, so a caption with text
 * this sets aside (a maker's caption in 3082 or 1036, say) still fails it. That is the dashboard's proof, and no claim about forms: what a declared
 * form's read-back compares is its own (form-layout-reconcile.js), and a Maker edit made to a form while it is being written is a known limitation.
 *
 *   comparableSavedFormXml('<form>...<labels><label description="Name" languagecode="1033" /><label description="Nombre" languagecode="3082" /></labels>...'
 *                          + '<labels><label description="Code" languagecode="1033" /></labels>...</form>',
 *                          '<form>...<labels><label description="Name" languagecode="1033" /></labels>...<labels><label description="Code" languagecode="1033" /></labels>...</form>')
 *     -> the saved text without `<label description="Nombre" languagecode="3082" />`
 *
 * @param {*} saved the saved read's FormXML; anything that is not text is returned as it is
 * @param {string|null} published the published read's FormXML, or null when the row has no published layer
 * @returns {*} `saved`, with the captions the rule sets aside taken out
 */
function comparableSavedFormXml(saved, published) {
  const { own, kept } = captionsKeptOf(saved, published);
  return own ? withoutCaptionsOutside(saved, own.captions, kept) : saved;
}

// THE RULE of comparableSavedFormXml: { own, kept } - the saved text's captions (captionSetsOf) and the languages compared - or { own: null } when it
// sets nothing aside (a saved text that is not text or not one document, or a published read that is not either, or no language on every <labels>).
function captionsKeptOf(saved, published) {
  const nothing = { own: null, kept: null };
  if (typeof saved !== 'string') return nothing;
  if (published !== null && typeof published !== 'string') return nothing;
  const own = captionSetsOf(saved);
  if (!own || !own.sets.length) return nothing;
  let common = null;
  for (const { languages } of own.sets) common = common ? new Set([...common].filter((lcid) => languages.has(lcid))) : new Set(languages);
  if (!common.size) return nothing;
  const kept = new Set(common);
  if (published !== null) {
    const theirs = captionsOf(published);
    if (!theirs) return nothing;
    for (const caption of theirs) {
      const lcid = languageOf(caption);
      if (lcid !== null) kept.add(lcid);
    }
  }
  return { own, kept };
}

/**
 * A dashboard's FormXML, of either layer, as it is compared for a build that wrote its captions in `lcid` alone. Which other languages a read carries, and
 * in which words, depends on the reader and on the moment. Live-measured for one tile sent with a 1033 caption, where the base language is 1031 and "Items" is
 * the name of its table, read by one user, nothing written in between but the dashboard's own publish:
 *   saved                         <labels><label description="Items" languagecode="1031" /><label description="List" languagecode="1033" /></labels>
 *   published, before and once after the publish   <labels><label description="Items" languagecode="1031" /></labels>
 *   published, after the publish                   <labels><label description="List" languagecode="1033" /></labels>
 * So comparableSavedFormXml, which goes by the languages the published read carries, answers another text for the same saved row from read to read, and no
 * hash recorded before the publish is found after it. Here instead, in each text on its own:
 *   - a cell's `<labels>` that has a caption in `lcid` keeps that one of its captions alone; one that has none stays as it is, so a layer that does not
 *     show the caption sent still differs;
 *   - a tab's or a section's `<labels>` of empty captions only, which the service words in the reader's language, becomes the one empty caption in `lcid`.
 * All else is byte for byte. A text with captions in `lcid` alone, or one that is not a well-formed document, is answered unchanged.
 */
function dashboardXmlIn(xml, lcid) {
  const read = typeof xml === 'string' ? readXmlElements(xml, (name) => name === 'label' || name === 'labels', { spans: true }) : { ok: false };
  if (!read.ok) return xml;
  let out = xml;
  for (const labels of read.elements.filter((e) => e.name === 'labels').reverse()) {
    const owner = labels.path.split('/').pop();
    if (!['cell', 'tab', 'section'].includes(owner)) continue;
    const text = xml.slice(labels.start, labels.end);
    const captions = read.elements.filter((e) => e.name === 'label' && e.start > labels.start && e.end < labels.end).map((e) => xml.slice(e.start, e.end));
    // Only captions as the service writes them, and nothing else between them: '<labels><label description="Items" languagecode="1031" /></labels>'.
    const all = captions.map((c) => /^<label description="([^"<]*)" languagecode="(\d+)" ?\/>$/.exec(c));
    if (!captions.length || all.includes(null) || text !== `<labels>${captions.join('')}</labels>`) continue;
    let kept;
    if (owner === 'cell') kept = captions.filter((c, i) => normalizeLanguageCode(all[i][2]) === lcid);
    else kept = all.every((c) => c[1] === '') ? [captions[0].replace(/languagecode="\d+"/, `languagecode="${lcid}"`)] : [];
    if (kept.length) out = `${out.slice(0, labels.start)}<labels>${kept.join('')}</labels>${out.slice(labels.end)}`;
  }
  return out;
}

// The controls whose caption is answered in the reader's language alone: an iframe, and a web resource, which has the same kind of cell.
const IN_ONE_LANGUAGE = /^<control\b[^>]*\bclassid="\{(?:FD2A7985-3187-444E-908D-6624B21F69C0|9FDF5F91-88B1-47F4-AD53-C11EFC01A01D)\}"/i;

// A FormXML in parts: the captions of each `<labels>` as the service writes them ({ texts: Map(lcid -> text), alone, start, end }), `alone` for one that is answered
// in one language alone, and `rest`, all the text beside them. null for a text that is not one well-formed document.
function captionParts(xml) {
  const read = typeof xml === 'string' ? readXmlElements(xml, (name) => name === 'labels', { spans: true }) : { ok: false };
  if (!read.ok) return null;
  const captions = [];
  let rest = '';
  let at = 0;
  for (const { start, end, path } of read.elements) {
    const labels = /^<labels>((?:<label description="[^"<]*" languagecode="\d+" ?\/>)+)<\/labels>$/.exec(xml.slice(start, end));
    if (!labels) continue;
    const texts = new Map([...labels[1].matchAll(/description="([^"]*)" languagecode="(\d+)"/g)].map((m) => [m[2], m[1]]));
    captions.push({ texts, alone: texts.size === 1 && (/(?:^|\/)(?:tab|section)$/.test(path) || IN_ONE_LANGUAGE.test(xml.slice(end, end + 400))), start, end });
    rest += `${xml.slice(at, start)}<labels/>`;
    at = end;
  }
  return { captions, rest: rest + xml.slice(at) };
}
const sameInCommon = (saved, published) => [...published.texts].every(([lcid, text]) => !saved.texts.has(lcid) || saved.texts.get(lcid) === text);

/**
 * Whether the two reads of one form or dashboard are the same where both answer. For an account that reads another language than the base one, a tab's, a section's
 * and an iframe's caption is answered in the reader's language alone, and the published read answers now that one, now the base one (live-measured of one
 * unchanged row):
 *   saved      <labels><label description="Map" languagecode="1033" /></labels>
 *   published  <labels><label description="Karte" languagecode="1031" /></labels>
 * So these are compared in the languages both reads have, and with none in common they say nothing: the rest of the layout decides, byte for byte. Any other
 * caption is answered in every language by the saved read and in fewer by the published one, so what the published one has must be saved. `every`: each caption
 * is compared as the first kind, for two texts that were cut to one language before (dashboardXmlIn).
 */
function agreeWhereBothAnswer(saved, published, every = false) {
  const [one, other] = [captionParts(saved), captionParts(published)];
  return !!one && !!other && one.rest === other.rest && one.captions.every((mine, i) => {
    const theirs = other.captions[i];
    return sameInCommon(mine, theirs) && (every || mine.alone || [...theirs.texts.keys()].every((lcid) => mine.texts.has(lcid)));
  });
}

// Both texts without the captions answered in one language alone that agree where both answer, for a comparison of the rest; as they are when they are not one layout.
function withoutAgreed(published, saved) {
  const [theirs, mine] = [captionParts(published), captionParts(saved)];
  if (!theirs || !mine || theirs.rest !== mine.rest) return [published, saved];
  const cut = (xml, { captions }) => captions.reduceRight((out, c, i) => (mine.captions[i].alone && sameInCommon(mine.captions[i], theirs.captions[i]) ? `${out.slice(0, c.start)}<labels/>${out.slice(c.end)}` : out), xml);
  return [cut(published, theirs), cut(saved, mine)];
}

/** Whether one of the `cells` (bare ids) of a dashboard's FormXML answers captions and none in `lcid`: what the account is not shown there, it can not see published. */
function answersWithout(xml, cells, lcid) {
  const { ok, elements } = readXmlElements(xml, (name) => name === 'cell' || name === 'label', { spans: true });
  if (!ok) return false;
  return elements.some((cell) => {
    if (cell.name !== 'cell' || !cells.has(String(cell.attrs.id).replace(/[{}]/g, '').toLowerCase())) return false;
    const captions = elements.filter((e) => e.name === 'label' && e.start > cell.start && e.end < cell.end);
    return captions.length > 0 && !captions.some((caption) => languageOf(caption) === lcid);
  });
}

/** The languages the FormXML has a caption in, or (`text`) a caption with text. Read as XML, so the order of a caption's attributes and their quotes do not matter. */
const captionLanguages = (xml, text) => new Set((captionsOf(xml) || []).filter((caption) => !text || caption.attrs.description).map(languageOf));

/** Whether the FormXML carries a caption with text in another language than `lcid`. */
const carriesOtherLanguage = (xml, lcid) => [...captionLanguages(xml, true)].some((code) => code !== lcid);

module.exports = { captionLanguages, carriesOtherLanguage, sameFormXmlAcrossLayers, needsBaseLanguage, sameDashboardLayers, publishHint, comparableSavedFormXml, dashboardXmlIn, agreeWhereBothAnswer, answersWithout };
