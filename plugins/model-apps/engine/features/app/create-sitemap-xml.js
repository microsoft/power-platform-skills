'use strict';
// The navigation XML an unnamed `apps.js create` records before its app is written: the same bytes the vendored SDK serializes for the
// authored navigation (one area, one group, one generative-page entry per page), made here from the authored definition and the validated
// base language, so that a rerun can resend the navigation without the SDK's workspace. The SDK stays the writer of every healthy create;
// this is what its write is checked against and what recovery sends.
//
// A versioned profile: `genpage-nav-1` is the SDK's serialization as the real-bundle test (create-sitemap-xml-real-bundle.test.js) observes it,
// byte for byte, for example (LCID 1036, a second page with no title):
//   <SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_0" ShowGroups="true" ResourceId="SitemapDesigner.NewTitle" DescriptionResourceId="SitemapDesigner.NewTitle"
//    IntroducedVersion="7.0.0.0"><Titles><Title LCID="1036" Title="Main" /></Titles><Group Id="group_0_0" ResourceId="SitemapDesigner.NewGroup" ... IsProfile="false">
//    <Titles>...</Titles><SubArea Id="sub_0_0_0" GenPageId="<page>" ResourceId="SitemapDesigner.NewSubArea" Client="All,Outlook,..." Sku="All,OnPremise,Live,SPLA"
//    AvailableOffline="true" PassParams="false" VectorIcon="/_imgs/TableIconsFluentV9/document_one_page_sparkle.svg"><Titles>...</Titles></SubArea>
//    <SubArea Id="sub_0_0_1" ... VectorIcon="..." /></Group></Area></SiteMap>
// An entry with an empty title has no <Titles> and closes itself. A bundle that changes a default fails that test; a record of another profile
// is never interpreted (`PROFILES` is closed).
//
// Pure: no Node built-in, no clock, no randomness, no locale.
const { GENPAGE_DEFAULT_VECTOR_ICON } = require('./genpage-subarea.js');

const PROFILE = 'genpage-nav-1';
const PROFILES = Object.freeze([PROFILE]);
const VERSION = '7.0.0.0';
const CLIENT = 'All,Outlook,OutlookLaptopClient,OutlookWorkstationClient,Web';
const SKU = 'All,OnPremise,Live,SPLA';

class SitemapProfileError extends Error {}

// Attribute text as the SDK escapes it: the five markup characters, and the three whitespace characters an attribute would otherwise
// normalize, as character references. A character XML 1.0 cannot carry (a control character, a lone surrogate, U+FFFE/U+FFFF) is refused,
// with the words the SDK refuses it with.
function attr(value) {
  const text = String(value);
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    const high = c >= 0xd800 && c <= 0xdbff;
    const low = c >= 0xdc00 && c <= 0xdfff;
    if (high && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { i += 1; continue; }
    if ((c < 0x20 && c !== 0x9 && c !== 0xa && c !== 0xd) || high || low || c === 0xfffe || c === 0xffff) {
      throw new SitemapProfileError(`Value contains U+${c.toString(16).toUpperCase().padStart(4, '0')}, a character not permitted in XML 1.0 (control char / lone surrogate / non-character); it cannot be serialized losslessly`);
    }
  }
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/\n/g, '&#xA;').replace(/\t/g, '&#x9;').replace(/\r/g, '&#xD;');
}
const titles = (lcid, title) => (title === '' ? '' : `<Titles><Title LCID="${lcid}" Title="${attr(title)}" /></Titles>`);

function exact(node, keys, what) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) throw new SitemapProfileError(`${what} is not an object`);
  const extra = Object.keys(node).filter((k) => !keys.includes(k));
  if (extra.length) throw new SitemapProfileError(`${what} has ${extra.join(', ')}, which ${PROFILE} does not serialize`);
  if (typeof node.id !== 'string' || typeof node.title !== 'string') throw new SitemapProfileError(`${what} has no id or title`);
}

/**
 * The navigation XML of `siteMap` (the app definition's `siteMap`: areas, groups, and generative-page entries only) in base language `lcid`.
 * Throws a SitemapProfileError for anything the profile does not describe; the create then refuses before it writes.
 */
function sitemapXml(siteMap, lcid, profile = PROFILE) {
  if (profile !== PROFILE) throw new SitemapProfileError(`${profile} is not a navigation profile this tool knows`);
  if (!Number.isInteger(lcid) || lcid <= 0 || lcid > 65535) throw new SitemapProfileError(`${lcid} is not a language code`);
  if (!siteMap || !Array.isArray(siteMap.areas) || Object.keys(siteMap).length !== 1) throw new SitemapProfileError('the navigation has no areas');
  const areas = siteMap.areas.map((area, a) => {
    exact(area, ['id', 'title', 'groups'], `area ${a}`);
    const groups = (Array.isArray(area.groups) ? area.groups : []).map((group, g) => {
      exact(group, ['id', 'title', 'subAreas'], `group ${a}.${g}`);
      const entries = (Array.isArray(group.subAreas) ? group.subAreas : []).map((sub, s) => {
        exact(sub, ['id', 'title', 'type', 'genPageId'], `entry ${a}.${g}.${s}`);
        if (sub.type !== 'GenPage' || typeof sub.genPageId !== 'string') throw new SitemapProfileError(`entry ${a}.${g}.${s} is not a generative page`);
        const head = `<SubArea Id="${attr(sub.id)}" GenPageId="${attr(sub.genPageId)}" ResourceId="SitemapDesigner.NewSubArea" Client="${CLIENT}" Sku="${SKU}" `
          + `AvailableOffline="true" PassParams="false" VectorIcon="${attr(GENPAGE_DEFAULT_VECTOR_ICON)}"`;
        return sub.title === '' ? `${head} />` : `${head}>${titles(lcid, sub.title)}</SubArea>`;
      });
      return `<Group Id="${attr(group.id)}" ResourceId="SitemapDesigner.NewGroup" DescriptionResourceId="SitemapDesigner.NewGroup" ToolTipResourseId="SitemapDesigner.Unknown" `
        + `IntroducedVersion="${VERSION}" IsProfile="false">${titles(lcid, group.title)}${entries.join('')}</Group>`;
    });
    return `<Area Id="${attr(area.id)}" ShowGroups="true" ResourceId="SitemapDesigner.NewTitle" DescriptionResourceId="SitemapDesigner.NewTitle" IntroducedVersion="${VERSION}">`
      + `${titles(lcid, area.title)}${groups.join('')}</Area>`;
  });
  return `<SiteMap IntroducedVersion="${VERSION}">${areas.join('')}</SiteMap>`;
}

module.exports = { PROFILE, PROFILES, SitemapProfileError, sitemapXml };
