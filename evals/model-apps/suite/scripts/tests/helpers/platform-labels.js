'use strict';
// What the platform does to the captions of a systemform's FormXML on its own, as live-measured, for the fakes to mirror. Each
// function takes a FormXML text and answers it changed; anything that is not a string is answered unchanged.

// A create of a form or dashboard whose tab or section carries no <labels>: the saved row holds an empty caption as the
// first child of each, e.g.
//   sent   <tab id="{…}" name="General" showlabel="true" …><columns>…
//   saved  <tab id="{…}" name="General" showlabel="true" …><labels><label description="" languagecode="1033" /></labels><columns>…
function withEmptyContainerCaptions(xml) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(/<(tab|section)\b([^>]*[^/])>(?!<labels>)/g, '<$1$2><labels><label description="" languagecode="1033" /></labels>');
}

// An organization with a second language provisioned: the SAVED read (RetrieveUnpublished) carries a caption in it beside the
// base-language one on SOME <labels> elements — those of a cell whose caption has text and carries none in that language yet,
// never a tab's or a section's. Its text is the platform's own, not a copy of the one sent: live, a tile sent as "By Priority"
// in 1033 read back with "Work Orders" in 3082 (engine/managed/formxml-layers.js), so the fake answers a fixed text of its own, e.g.
//   sent   <cell …><labels><label description="Site Name" languagecode="1033" /></labels>
//   saved  <cell …><labels><label description="Site Name" languagecode="1033" /><label description="Platform caption" languagecode="3082" /></labels>
// A cell sent with a caption in that language already is read back as sent. The PUBLISHED read (a plain GET of the row) never
// returns a caption in it.
const PLATFORM_CAPTION = 'Platform caption';
// A cell whose control is an IFRAME tile (helpers/dashboard-formxml.js IFRAME_CLASS).
const IFRAME_CONTROL = /^<control\b[^>]*\bclassid="\{FD2A7985-3187-444E-908D-6624B21F69C0\}"/i;
function withSecondLanguageCaptions(xml, lcid, { iframeBaseOnly = false } = {}) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(/(<cell\b[^>]*>)<labels>((?:<label [^>]*\/>)+)<\/labels>(?=(<control\b[^>]*>)?)/g, (all, cell, labels, control) => {
    const base = /<label description="([^"]+)" languagecode="1033" \/>/.exec(labels);
    if (!base || labels.includes(`languagecode="${lcid}"`)) return all;
    if (iframeBaseOnly && control && IFRAME_CONTROL.test(control)) return all;
    return `${cell}<labels>${labels}<label description="${PLATFORM_CAPTION}" languagecode="${lcid}" /></labels>`;
  });
}

// The same organization, as a write of a dashboard stores it (live-measured: a create that sent each new tile its caption
// in 1033 and 3082): a view-list tile's cell keeps every caption sent; an IFRAME tile's cell keeps only its base-language
// one, and the platform adds none of its own to it (withSecondLanguageCaptions with `iframeBaseOnly`). No sent caption is
// stored with other text:
//   sent   <cell …><labels><label description="Crew map" languagecode="1033" /><label description="Crew map" languagecode="3082" /></labels><control … classid="{FD2A7985-…}">
//   saved  <cell …><labels><label description="Crew map" languagecode="1033" /></labels><control … classid="{FD2A7985-…}">
function withIframeCaptionsInBaseLanguageOnly(xml) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(/(<cell\b[^>]*><labels>)((?:<label [^>]*\/>)+)(<\/labels>)(?=(<control\b[^>]*>))/g, (all, pre, labels, post, control) => {
    if (!IFRAME_CONTROL.test(control)) return all;
    const kept = (labels.match(/<label [^>]*\/>/g) || []).filter((l) => /languagecode="1033"/.test(l));
    return `${pre}${kept.join('')}${post}`;
  });
}

// What a read answers of the captions a form or dashboard holds (live-measured for an account reading English where the base language is German). An IFRAME
// tile's, a tab's and a section's is answered in one language alone: `reader`'s, or the base one where there is none in it or `reader` is null, as the
// published read answers at times of the same row. A cell of any other tile, and a field's, is answered whole in the saved read and in that one language in the
// published one (`published`).
//   held      <labels><label description="Karte" languagecode="1031" /><label description="Map" languagecode="1033" /></labels><control … classid="{FD2A7985-…}">
//   answered  <labels><label description="Map" languagecode="1033" /></labels><control …>
const LABELS = '(<(?:tab|section|cell)\\b[^>]*>)<labels>((?:<label [^>]*\\/>)+)<\\/labels>(?=(<control\\b[^>]*>)?)';
const languageIn = (label) => Number(/languagecode="(\d+)"/.exec(label)[1]);
const labelsIn = (xml) => xml.match(/<label [^>]*\/>/g) || [];
function asAnswered(xml, reader, base, { published = false } = {}) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(new RegExp(LABELS, 'g'), (all, open, labels, control) => {
    if (!published && open.startsWith('<cell') && !(control && IFRAME_CONTROL.test(control))) return all;
    const held = labelsIn(labels);
    const shown = held.find((l) => languageIn(l) === reader) || held.find((l) => languageIn(l) === base);
    return shown ? `${open}<labels>${shown}</labels>` : all;
  });
}

// A save merges captions by language (live-measured): one it leaves out is kept, under the id of its element.
function withKeptCaptions(sent, held) {
  if (typeof sent !== 'string' || typeof held !== 'string') return sent;
  const idOf = (open) => (/\bid="([^"]*)"/.exec(open) || [])[1];
  const was = new Map([...held.matchAll(new RegExp(LABELS, 'g'))].map(([, open, labels]) => [idOf(open), labelsIn(labels)]));
  return sent.replace(new RegExp(LABELS, 'g'), (all, open, labels) => {
    const now = labelsIn(labels);
    const kept = (was.get(idOf(open)) || []).filter((l) => !now.some((n) => languageIn(n) === languageIn(l)));
    return kept.length ? `${open}<labels>${[...now, ...kept].sort((a, b) => languageIn(a) - languageIn(b)).join('')}</labels>` : all;
  });
}

function withoutLanguage(xml, lcid) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(new RegExp(`<label [^>]*languagecode="${lcid}" \\/>`, 'g'), '');
}

// The published read straight after a publish answers: a cell's caption still being rewritten — empty here — while a read
// some seconds later is the saved layer exactly.
function withRewritingCellCaptions(xml) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(/(<cell\b[^>]*><labels><label description=")[^"]*(")/g, '$1$2');
}

// A type-0 dashboard's published layer right after its create. Live-verified on 9.2.26115.1: the identity, the token and
// `publishedon` are published at once, but for a period every caption on the plain read is blank, its token unchanged, e.g.
//   saved      <cell …><labels><label description="Status" languagecode="1033" /></labels>
//   published  <cell …><labels><label description="" languagecode="1033" /></labels>
// The period ended on its own, at no known time and with no publish sent, on one dashboard and never began on another; on
// 9.2.26102.148 it was never seen. The fakes' default is a WORST-CASE MODEL of that window: blank until the dashboard's own
// publish or its next save (modelled, not measured — the save that "revealed" the captions live was very likely the window
// closing). Their option `createPublishesDashboardCaptions: true` is the case without a window (the captions published with the
// create, as on 9.2.26102.148), and `dashboardCaptionWindowReads: n` a window that closes by itself after n plain reads of the row.
const CREATE_PUBLISHES_DASHBOARD_CAPTIONS = false;

// A form of a table's published layer right after its create (live-verified on 9.2.26115.1 for a Main form): the identity, the
// token and `publishedon` are published at once, but each TAB's and SECTION's own caption reads blank on the plain read — a
// cell's keeps its text — until a PublishXml that names the form's table:
//   saved      <tab …><labels><label description="General" languagecode="1033" /></labels>…<cell …><labels><label description="Name" … />
//   published  <tab …><labels><label description="" languagecode="1033" /></labels>…<cell …><labels><label description="Name" … />
// (A tab "General", a section "Section A" and a cell "Name" answered 16 characters shorter on the plain read: exactly the
// tab's and the section's caption.) Only the <labels> that is a tab's or section's first child is blanked.
// INPUT RESTRICTION: these are test helpers over the FormXML this repo's tests and the SDK write, not a FormXML parser. A tab's or
// section's <labels> is found only when it is the element's FIRST child (whitespace aside) — one after another child is left as
// it is — and a caption is blanked only in a double-quoted `description="…"`; a single-quoted one is left. A test that sends
// either shape would see those captions published as written, so a test that needs them blanked must write them in this shape.
function withBlankContainerCaptions(xml) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(/(<(?:tab|section)\b[^>]*[^/]>\s*<labels>)([\s\S]*?)(<\/labels>)/g, (all, open, labels, close) => `${open}${withBlankCaptions(labels)}${close}`);
}
function withBlankCaptions(xml) {
  if (typeof xml !== 'string') return xml;
  return xml.replace(/(<label\b[^>]*?\bdescription=")[^"]*(")/g, '$1$2');
}

// An app's PublishXml with a saved edit of a dashboard the app holds pending (live-verified on 9.2.26115.1): the saved FormXML's
// non-label changes are published (a cell's Url), its caption text is not. Modelled by position: the n-th caption of the saved
// FormXML takes the text of the n-th caption of the published one, and a caption the published layer has no n-th of reads blank.
function withLabelTextOf(savedXml, publishedXml) {
  if (typeof savedXml !== 'string') return savedXml;
  const texts = typeof publishedXml === 'string' ? [...publishedXml.matchAll(/<label\b[^>]*?\bdescription="([^"]*)"/g)].map((m) => m[1]) : [];
  let at = 0;
  return savedXml.replace(/(<label\b[^>]*?\bdescription=")[^"]*(")/g, (all, pre, post) => `${pre}${texts[at++] ?? ''}${post}`);
}

module.exports = { PLATFORM_CAPTION, withEmptyContainerCaptions, withSecondLanguageCaptions, withIframeCaptionsInBaseLanguageOnly, asAnswered, withKeptCaptions, withoutLanguage, withRewritingCellCaptions, withBlankCaptions, withBlankContainerCaptions, withLabelTextOf, CREATE_PUBLISHES_DASHBOARD_CAPTIONS };
