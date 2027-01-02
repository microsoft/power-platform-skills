'use strict';
// Whether a save would lose what somebody else changed, or an edit an earlier run made and could not save. Pure.
//
// Four states of one artifact (engine/features/app/save-conflict.js says where each comes from):
//   base    what the build had read before its edit        local   the copy with the edit that was not saved
//   server  what the environment holds now                 wanted  what this run is about to save
// Each is read as a set of FACTS about its structure, and a change is a fact that is new or gone:
//   there(entry)               the entry is there
//   in(entry, parent)          and in this parent
//   has(entry, member)         it has a value of its own here: a text somebody cleared is a change, whatever another save would put there
//   own(entry, member, value)  and this one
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
// No member, null and '' are one state: the SDK leaves a cleared text out, and a spec or the service may write ''.
const without = (value, names) => Object.fromEntries(Object.entries(value || {}).filter(([name, part]) => part !== undefined && part !== null && part !== '' && !names.includes(name)));

// A navigation entry is named by where it goes (its type and target), an area or a group by its id. One with no such name has none here, and its
// parent is compared whole.
//   { id: 'sub_0_0_1', title: 'Loans', type: 'Entity', entity: 'gdl_loan', bag: { a: [['Id', 'sub_0_0_1'], ...], c: [...] } }
const targetOf = (entry) => subAreaTargetKey(entry) || null;
const idOf = (entry) => (typeof entry.id === 'string' && entry.id ? entry.id : null);
const called = (entry, key) => (entry.title ? `"${entry.title}"` : key ? key.slice(key.indexOf(':') + 1) : 'an entry without a name');

function navigation(siteMap) {
  const node = (kind, entry, name, kids, rest) => ({ key: name === null ? null : `${kind}:${name}`, id: idOf(entry), label: `${kind === 'entry' ? 'the navigation entry' : `the ${kind}`} ${called(entry, name)}`, own: rest, kids });
  const areas = ((siteMap && siteMap.areas) || []).map((area) => node('area', area, idOf(area), (area.groups || []).map((group) => node('group', group, idOf(group),
    (group.subAreas || []).map((entry) => node('entry', entry, targetOf(entry), [], without(entry, []))), without(group, ['subAreas']))), without(area, ['groups'])));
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

// The id of an entry that was drawn for it by a run is left out: another run draws another.
const undrawn = (member, value) => (member === 'bag' && isObject(value) && Array.isArray(value.a) ? { ...value, a: value.a.filter((pair) => !(Array.isArray(pair) && pair[0] === 'Id')) } : value);
const contentOf = (node, isDrawn = () => false) => {
  const own = isDrawn(node) ? Object.fromEntries(Object.entries(node.own).filter(([member]) => member !== 'id').map(([member, value]) => [member, undrawn(member, value)])) : node.own;
  return [node.key, own, node.kids.map((kid) => contentOf(kid, isDrawn))];
};

function factsOf(tree, doubtful, known) {
  const facts = new Map();
  const put = (...fact) => facts.set(canonical(fact), fact);
  const own = (node) => {
    // The id of an entry that neither the base nor the server has was drawn for it by a run; another run draws another.
    const drawn = node.id !== null && !known.has(node.key);
    for (const [member, value] of Object.entries(node.own)) {
      if (drawn && member === 'id') continue;
      put('has', node.key, member);
      put('own', node.key, member, drawn ? undrawn(member, value) : value);
    }
  };
  const visit = (node) => {
    own(node);
    if (doubtful.has(node.key)) {
      put('whole', node.key, node.kids.map((kid) => contentOf(kid)));
      return;
    }
    node.kids.forEach((kid, i) => {
      put('there', kid.key);
      put('in', kid.key, node.key);
      for (const next of node.kids.slice(i + 1)) put('before', node.key, kid.key, next.key);
      visit(kid);
    });
  };
  visit(tree);
  return facts;
}

const MEMBERS = { description: 'description', name: 'name', aiDescription: 'routing description', title: 'title', width: 'width' };
const say = (value) => (value === undefined ? 'nothing' : JSON.stringify(value));
const KINDS = Object.freeze({ has: 'own', own: 'own', there: 'in', in: 'in', before: 'before', whole: 'whole' });

/**
 * What `wanted` would lose. Answers one entry per thing lost: { side, what, was, theirs, wanted, full }. `was` is its value in the base, `theirs` the
 * one of the other side (the server's, or the unsaved local edit's: `side` says which) and `wanted` this run's, each in words and whole: an approval is
 * asked for what is printed. `full` is the same as data, complete, for the approval to be tied to.
 * @param {'app' | 'view'} type
 * @param {{ base: object, local: object, server: object, wanted: object }} states
 */
function lostChanges(type, states) {
  const trees = [states.base, states.local, states.server, states.wanted].map((state) => treeOf(type, state || {}));
  const doubtful = doubtfulParents(trees);
  const placed = trees.map((tree) => { const at = new Map(); walk(tree, (node, parent) => { if (node.key !== null) at.set(node.key, { node, parent: parent && parent.key }); }); return at; });
  const known = new Set([...placed[0].keys(), ...placed[2].keys()]);
  const [base, local, server, wanted] = trees.map((tree, n) => ({ facts: factsOf(tree, doubtful, known), at: placed[n] }));
  const labels = new Map();
  for (const at of placed) for (const [key, { node }] of at) labels.set(key, node.label);
  const labelOf = (key) => labels.get(key) || key;
  const isDrawn = (node) => node.id !== null && !server.at.has(node.key);
  // What one state says of a change, as data and in words.
  const read = {
    own: (state, key, member) => { const one = state.at.get(key); return one ? one.node.own[member] : undefined; },
    in: (state, key) => { const one = state.at.get(key); return one ? { parent: one.parent, content: contentOf(one.node, isDrawn) } : null; },
    before: (state, key) => { const one = state.at.get(key); return one ? one.node.kids.map((kid) => kid.key) : null; },
    whole: (state, key) => { const one = state.at.get(key); return one ? one.node.kids.map((kid) => contentOf(kid, isDrawn)) : null; },
  };
  const words = {
    own: say,
    in: (value) => (value ? `in ${labelOf(value.parent)}` : 'not there'),
    before: (value) => (value ? value.map(labelOf).join(', ') || 'empty' : 'not there'),
    whole: (value) => (value ? say(value) : 'not there'),
  };
  const found = [];
  for (const [side, theirs] of [['server', server], ['local', local]]) {
    const lost = new Map();
    const note = ([fact, key, member]) => {
      const kind = KINDS[fact];
      lost.set(kind === 'own' ? `own ${key} ${member}` : `${kind} ${key}`, { kind, key, member });
    };
    // The order is compared over the entries both have in that parent: one that came, went or moved is said as that.
    const both = ([fact, parent, ...pair]) => fact !== 'before' || pair.every((key) => [theirs, wanted].every((state) => state.at.has(key) && state.at.get(key).parent === parent));
    for (const [id, fact] of theirs.facts) if (!base.facts.has(id) && !wanted.facts.has(id) && both(fact)) note(fact);
    for (const [id, fact] of base.facts) if (!theirs.facts.has(id) && wanted.facts.has(id) && both(fact)) note(fact);
    // An entry that came or went as a whole is one thing. What a moved one holds is said on its own: it may be lost as well.
    for (const [about, { kind, key }] of lost) {
      if (kind === 'own' && lost.has(`in ${key}`) && (!theirs.at.has(key) || (!base.at.has(key) && !wanted.at.has(key)))) lost.delete(about);
    }
    // What was changed first, and where things stand last: an entry that came or went changes the order around it as well.
    const weight = ['own', 'in', 'whole', 'before'];
    for (const { kind, key, member } of [...lost.values()].sort((a, b) => weight.indexOf(a.kind) - weight.indexOf(b.kind))) {
      const what = kind === 'own' ? `${labelOf(key)}: ${MEMBERS[member] || `its ${member}`}` : kind === 'in' ? labelOf(key) : kind === 'before' ? `the order in ${labelOf(key)}` : `what is in ${labelOf(key)}`;
      const values = [base, theirs, wanted].map((state) => read[kind](state, key, member));
      const [was, is, will] = values.map(words[kind]);
      found.push({ side, what, was, theirs: is, wanted: will, full: [kind, key, member, ...values].map((value) => (value === undefined ? null : value)) });
    }
  }
  return found;
}

/** Whether two states of an artifact are the same in everything that is compared here. */
function sameState(type, one, other) {
  const trees = [one, other].map((state) => treeOf(type, state || {}));
  const doubtful = doubtfulParents([trees[0], trees[0], trees[1]]);
  const known = new Set(trees.flatMap((tree) => { const keys = []; walk(tree, (node) => keys.push(node.key)); return keys; }));
  const [a, b] = trees.map((tree) => factsOf(tree, doubtful, known));
  return a.size === b.size && [...a.keys()].every((id) => b.has(id));
}

/**
 * The state a copy was made from: the SDK's list of differences (`diffArtifact`) taken back.
 *   [{ pointer: '/siteMap/areas/0/groups/0/title', type: 'modified', oldValue: 'Desk', newValue: 'Counter' }, { pointer: '/columns/3', type: 'added', newValue: { ... } }]
 * The SDK compares two lists place by place: what one has beyond the end of the other is listed in ascending order, each at its index in the list that
 * has it. So additions are taken off from the last one back, and removals are put back from the first one on, each at the index it had.
 * Throws when the list does not fit the copy, or when the whole artifact is one addition: then it is a create nobody confirmed and has no base.
 */
function baseOf(copy, changes) {
  const base = JSON.parse(JSON.stringify(copy)); // the copy is a JSON file
  const misfit = (pointer) => new Error(`the list of local changes does not fit the local copy at ${pointer || 'its root'}`);
  const added = (change) => change.type === 'added';
  for (const { pointer, type, oldValue, newValue } of [...changes.filter(added).reverse(), ...changes.filter((change) => !added(change))]) {
    const path = String(pointer).split('/').slice(1).map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    const last = path.pop();
    const at = path.reduce((value, part) => (isObject(value) ? value[part] : undefined), base);
    if (last === undefined || !isObject(at)) throw misfit(pointer);
    if (type !== 'removed' && canonical(at[last]) !== canonical(newValue)) throw misfit(pointer);
    if (Array.isArray(at) && type !== 'modified' && Number(last) !== (type === 'added' ? at.length - 1 : at.length)) throw misfit(pointer);
    if (type === 'added') { if (Array.isArray(at)) at.pop(); else delete at[last]; } else at[last] = oldValue;
  }
  return base;
}

module.exports = { lostChanges, sameState, baseOf, canonical };
