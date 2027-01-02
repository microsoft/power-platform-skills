'use strict';
// The caption of a dashboard's iframe or web resource tile, for an account that reads another language than the build writes. Dataverse keeps a caption in every
// language and answers such a tile's in the reader's alone. Live-measured, saved as 1031, 1033 and 1041, and read by an account that reads English:
//   <cell id="{...}"><labels><label description="Map" languagecode="1033" /></labels><control ... classid="{FD2A7985-...}">
// So the caption in the language of the build is not shown to this account, and that says nothing of it: nothing is written for it, and what is known of it is
// what the build declared. A view's and a chart's tile is answered in every language and is compared as it is read.
const { normalizeLanguageCode } = require('../../contract/app-spec.js');

const IN_THE_READERS_LANGUAGE = new Set(['iframe', 'webresource']);
const bareId = (id) => String(id == null ? '' : id).replace(/[{}]/g, '').toLowerCase();
const nodeOf = (child) => (child && child.node) || child;
const named = (el, name) => ((el && el.c) || []).map(nodeOf).filter((x) => x && x.n === name);
const attrOf = (el, name) => (((el && el.a) || []).find((p) => Array.isArray(p) && p[0] === name) || [])[1];
const mapChildren = (el, fn) => ({ ...el, c: (el.c || []).map((ch) => (ch && ch.node ? { ...ch, node: fn(ch.node) } : fn(ch))) });
const languageOf = (label) => normalizeLanguageCode(attrOf(label, 'languagecode'));
const isCaption = (l) => !(l.c || []).length && (l.a || []).length === 2 && typeof attrOf(l, 'description') === 'string' && languageOf(l) !== null;

// `bag` with `fn(labels, id)` in place of the <labels> of each cell whose one control is in `ids`.
function mapLabels(bag, ids, fn) {
  const walk = (el) => {
    if (!el || typeof el !== 'object') return el;
    const controls = el.n === 'cell' ? named(el, 'control') : [];
    const id = controls.length === 1 ? bareId(attrOf(controls[0], 'id')) : '';
    const lists = id && ids.has(id) ? named(el, 'labels') : [];
    return lists.length === 1 ? mapChildren(el, (x) => (x === lists[0] ? fn(x, id) : x)) : mapChildren(el, walk);
  };
  return walk(bag);
}

/**
 * `art` (a dashboard as the SDK reads it) with the caption in `languageCode` that `declaration` gives a tile, beside the one answered, on each tile that
 * answers one in another language alone. `tiles`: [{ key: '<dashboard>/<tile>', id }]; `except`: tiles (bare ids) left as they are read.
 * Answers { art, unshown, others }: the bare ids of those tiles, and of the ones among them whose answered text is another than the declared. Without one, the same `art`.
 */
function captionsAsDeclared(art, { declaration, key, tiles, languageCode, except = new Set() }) {
  const [own, unshown, others] = [normalizeLanguageCode(languageCode), new Set(), new Set()];
  const names = new Map(((declaration && declaration.tiles) || []).filter((t) => t && typeof t.name === 'string').map((t) => [`${key}/${t.key}`, t.name]));
  const types = new Map(((art && art.components) || []).map((c) => [bareId(c.id), c.type]));
  const text = new Map(tiles.map((t) => [bareId(t.id), names.get(t.key)]).filter(([id, name]) => name !== undefined && !except.has(id) && IN_THE_READERS_LANGUAGE.has(types.get(id))));
  if (own === null || !text.size) return { art, unshown, others };
  const bag = mapLabels(art.bag, text, (labels, id) => {
    const [answered, more] = named(labels, 'label');
    if (!answered || more || !isCaption(answered) || languageOf(answered) === own) return labels;
    unshown.add(id);
    if (attrOf(answered, 'description') !== text.get(id)) others.add(id);
    return { ...labels, c: [{ n: 'label', a: [['description', text.get(id)], ['languagecode', String(own)]], c: [] }, ...labels.c] };
  });
  return unshown.size ? { art: { ...art, bag, components: art.components.map((c) => (unshown.has(bareId(c.id)) ? { ...c, name: text.get(bareId(c.id)) } : c)) }, unshown, others } : { art, unshown, others };
}

/**
 * The artifact captionsAsDeclared made (`unshown` are its tiles), or one modelled on it, as it is compared: without an answered caption of the tile's own text.
 * An earlier release sent a tile's caption in every language; which of them is answered depends on who reads, and says no more than the tile's own. Any other
 * text stays, and is held to what was there before.
 */
function withoutRepeatedCaptions(art, unshown, languageCode) {
  if (!unshown.size) return art;
  const own = normalizeLanguageCode(languageCode);
  const text = new Map(art.components.map((c) => [bareId(c.id), c.name]));
  return { ...art, bag: mapLabels(art.bag, unshown, (labels, id) => ({ ...labels, c: labels.c.filter((l) => languageOf(nodeOf(l)) === own || attrOf(nodeOf(l), 'description') !== text.get(id)) })) };
}

/** `art`, a read of the dashboard the committed `group` binds, as its proof is compared with it. */
function asLastDeclared(group, art, languageCode) {
  const tiles = Object.entries((group && group.consumerState && group.consumerState.tiles) || {}).map(([key, t]) => ({ key, id: t.id }));
  const read = captionsAsDeclared(art, { declaration: group && group.originalDeclaration, key: group && group.key, tiles, languageCode });
  return withoutRepeatedCaptions(read.art, read.unshown, languageCode);
}

module.exports = { captionsAsDeclared, withoutRepeatedCaptions, asLastDeclared };
