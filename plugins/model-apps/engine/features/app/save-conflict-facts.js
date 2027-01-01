'use strict';
// Whether a save would lose what somebody else changed, or an edit an earlier run made and could not save. Pure.
//
// Four states of one artifact (engine/features/app/save-conflict.js says where each comes from):
//   base    what the build had read before its edit        local   the copy with the edit that was not saved
//   server  what the environment holds now                 wanted  what this run is about to save
// Each is read as a set of FACTS about its structure, and a change is a fact that is new or gone:
//   in(entry, parent)          the entry is there, and in this parent
//   own(entry, member, value)  one of its own values
//   before(parent, a, b)       a stands before b in that parent
//   whole(parent, content)     everything below a parent whose entries cannot be told apart
// So an entry moved to another group, and a column put in between two others, are changes of their own, whatever else stayed the same.
//
// A change is LOST when a new fact of it is not in `wanted`, or a fact it took away is back. Nothing here says who made it. The site map
// merge (sitemap-merge.js) matches moved entries by target in order to carry them over; its answer says nothing about
// what was changed, so it is not asked.

const { subAreaTargetKey } = require('./sitemap-merge.js');

const isObject = (value) => value !== null && typeof value === 'object';
const canonical = (value) => JSON.stringify(value, (key, part) => (isObject(part) && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));
const without = (value, names) => Object.fromEntries(Object.entries(value || {}).filter(([name]) => !names.includes(name)));

// A navigation entry is named by where it goes (its type and target), an area or a group by its id. One with no such name has none here, and its
// parent is compared whole.
//   { id: 'sub_0_0_1', title: 'Loans', type: 'Entity', entity: 'gdl_loan', bag: { a: [['Id', 'sub_0_0_1'], ...], c: [...] } }
const targetOf = (entry) => subAreaTargetKey(entry) || null;
const idOf = (entry) => (typeof entry.id === 'string' && entry.id ? entry.id : null);
const called = (entry, key) => (entry.title ? `"${entry.title}"` : key ? key.slice(key.indexOf(':') + 1) : 'an entry without a name');

function navigation(siteMap) {
  const node = (kind, entry, name, kids, rest) => ({ key: name === null ? null : `${kind}:${name}`, id: idOf(entry), label: `${kind === 'entry' ? 'the navigation entry' : `the ${kind}`} ${called(entry, name)}`, own: rest, kids });
  const areas = ((siteMap && siteMap.areas) || []).map((area) => node('area', area, idOf(area), (area.groups || []).map((group) => node('group', group, idOf(group),
    (group.subAreas || []).map((entry) => node('entry', entry, targetOf(entry), [], entry)), without(group, ['subAreas']))), without(area, ['groups'])));
  return { key: 'navigation', id: null, label: 'the navigation', own: without(siteMap, ['areas']), kids: areas };
}
function treeOf(type, artifact) {
  if (type === 'app') return { key: 'app', id: null, label: 'the app', own: without(artifact, ['id', 'siteMap']), kids: [navigation(artifact.siteMap)] };
  // `order` repeats the position, which the facts say already.
  const columns = (artifact.columns || []).map((column) => ({ key: column && column.name ? `column:${String(column.name).toLowerCase()}` : null, id: null, label: `the column ${column && column.name}`, own: without(column, ['order']), kids: [] }));
  return { key: 'view', id: null, label: 'the view', own: without(artifact, ['id', 'columns']), kids: columns };
}
const walk = (node, visit, parent = null) => { visit(node, parent); for (const kid of node.kids) walk(kid, visit, node); };

/** The parents whose entries cannot be told apart: one without a name, one that is there twice in a state, or one deleted and made again. */
function doubtfulParents(trees) {
  const doubtful = new Set();
  const seen = trees.map((tree) => {
    const at = new Map();
    walk(tree, (node, parent) => {
      if (!parent) return;
      if (node.key === null) doubtful.add(parent.key);
      else at.set(node.key, [...(at.get(node.key) || []), { id: node.id, parent: parent.key }]);
    });
    return at;
  });
  const [base, , server] = seen;
  for (const key of new Set(seen.flatMap((at) => [...at.keys()]))) {
    const twice = seen.some((at) => (at.get(key) || []).length > 1);
    const [was, is] = [base.get(key), server.get(key)];
    if (twice || (was && is && was[0].id !== is[0].id)) for (const at of seen) for (const one of at.get(key) || []) doubtful.add(one.parent);
  }
  return doubtful;
}

function factsOf(tree, doubtful, known) {
  const facts = new Map();
  const put = (...fact) => facts.set(canonical(fact), fact);
  const own = (node) => {
    // The id of an entry that neither the base nor the server has was drawn for it by a run; another run draws another.
    const drawn = node.id !== null && !known.has(node.key);
    for (const [member, value] of Object.entries(node.own)) {
      if (value === undefined || (drawn && member === 'id')) continue;
      const bag = drawn && member === 'bag' && isObject(value) && Array.isArray(value.a) ? { ...value, a: value.a.filter((pair) => !(Array.isArray(pair) && pair[0] === 'Id')) } : value;
      put('own', node.key, member, bag);
    }
  };
  const visit = (node) => {
    own(node);
    if (doubtful.has(node.key)) {
      const content = (kid) => [kid.key, kid.own, kid.kids.map(content)];
      put('whole', node.key, node.kids.map(content));
      return;
    }
    node.kids.forEach((kid, i) => {
      put('in', kid.key, node.key);
      for (const next of node.kids.slice(i + 1)) put('before', node.key, kid.key, next.key);
      visit(kid);
    });
  };
  visit(tree);
  return facts;
}

const MEMBERS = { description: 'description', name: 'name', aiDescription: 'routing description', title: 'title', width: 'width' };
const SPOKEN = 160;
const say = (value) => (value === undefined ? 'nothing' : ((text) => (text.length > SPOKEN ? `${text.slice(0, SPOKEN)}...` : text))(JSON.stringify(value)));

/**
 * What `wanted` would lose. Answers one entry per thing lost: { what, was, theirs, wanted, facts }, `was` its value in the base, `theirs` the one
 * of the other side (the server's, or the unsaved local edit's: `side` says which) and `wanted` this run's; `facts` is what an approval is tied to.
 * @param {'app' | 'view'} type
 * @param {{ base: object, local: object, server: object, wanted: object }} states
 */
function lostChanges(type, states) {
  const trees = [states.base, states.local, states.server, states.wanted].map((state) => treeOf(type, state || {}));
  const doubtful = doubtfulParents(trees);
  const keysOf = (tree) => { const keys = []; walk(tree, (node) => keys.push(node.key)); return keys; };
  const known = new Set([...keysOf(trees[0]), ...keysOf(trees[2])]);
  const [base, local, server, wanted] = trees.map((tree) => factsOf(tree, doubtful, known));
  const labels = new Map();
  for (const tree of trees) walk(tree, (node) => { if (node.key !== null) labels.set(node.key, node.label); });
  const labelOf = (key) => labels.get(key) || key;
  const found = [];
  for (const [side, theirs] of [['server', server], ['local', local]]) {
    const lost = new Map();
    const note = (id, fact) => {
      const [kind, key, member] = fact;
      const about = kind === 'own' ? `own ${key} ${member}` : `${kind} ${key}`;
      if (!lost.has(about)) lost.set(about, { kind, key, member, facts: [] });
      lost.get(about).facts.push(id);
    };
    for (const [id, fact] of theirs) if (!base.has(id) && !wanted.has(id)) note(id, fact);
    for (const [id, fact] of base) if (!theirs.has(id) && wanted.has(id)) note(id, fact);
    // An entry that came, went or moved is one thing, whatever it holds.
    for (const [about, one] of lost) {
      const entry = one.kind === 'own' ? lost.get(`in ${one.key}`) : undefined;
      if (entry) { entry.facts.push(...one.facts); lost.delete(about); }
    }
    // What was changed first, and where things stand last: an entry that came or went changes the order around it as well.
    const weight = ['own', 'in', 'whole', 'before'];
    for (const { kind, key, member, facts } of [...lost.values()].sort((a, b) => weight.indexOf(a.kind) - weight.indexOf(b.kind))) {
      const value = (state) => {
        if (kind === 'own') return say([...state.values()].filter(([k, n, m]) => k === 'own' && n === key && m === member).map((fact) => fact[3])[0]);
        const parents = [...state.values()].filter(([k, n]) => k === 'in' && n === key).map((fact) => labelOf(fact[2]));
        return kind === 'in' ? (parents[0] ? `in ${parents[0]}` : 'not there') : null;
      };
      const what = kind === 'own' ? `${labelOf(key)}: ${MEMBERS[member] || `its ${member}`}` : kind === 'in' ? labelOf(key) : kind === 'before' ? `the order in ${labelOf(key)}` : `what is in ${labelOf(key)}`;
      found.push({ side, what, was: value(base), theirs: value(theirs), wanted: value(wanted), facts: facts.sort() });
    }
  }
  return found;
}

/**
 * The state a copy was made from: the SDK's list of differences (`diffArtifact`) taken back, last one first.
 *   [{ pointer: '/siteMap/areas/0/groups/0/title', type: 'modified', oldValue: 'Desk', newValue: 'Counter' }, { pointer: '/columns/3', type: 'added', newValue: { ... } }]
 * Throws when the list does not fit the copy, or when the whole artifact is one addition: then it is a create nobody confirmed and has no base.
 */
function baseOf(copy, changes) {
  const base = JSON.parse(JSON.stringify(copy)); // the copy is a JSON file
  const misfit = (pointer) => new Error(`the list of local changes does not fit the local copy at ${pointer || 'its root'}`);
  for (const { pointer, type, oldValue, newValue } of [...changes].reverse()) {
    const path = String(pointer).split('/').slice(1).map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    const last = path.pop();
    const at = path.reduce((value, part) => (isObject(value) ? value[part] : undefined), base);
    if (last === undefined || !isObject(at)) throw misfit(pointer);
    if (type !== 'removed' && canonical(at[last]) !== canonical(newValue)) throw misfit(pointer);
    if (type === 'added') { if (Array.isArray(at)) at.splice(Number(last), 1); else delete at[last]; } else if (type === 'removed' && Array.isArray(at)) at.splice(Number(last), 0, oldValue); else at[last] = oldValue;
  }
  return base;
}

module.exports = { lostChanges, baseOf, canonical };
