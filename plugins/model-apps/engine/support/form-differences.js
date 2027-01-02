'use strict';
// What differs between two states of a form or a dashboard, as the SDK reads them: for the words of a stop, never for a decision. Pure.
//
// Nothing that differs is left out: two lists are compared entry by entry where each entry has a name of its own in both, and place by place where not, and
// whatever no name is known for is said by where it stands. So two states that are not the same always give at least one difference.
//
//   cell     { id, visible, colspan, control: { id, classId, fieldName, label, parameters: { ... } }, bag }
//   XML      bag: { a: [['ispreviewenabled', 'false'], ...], c: [{ i: 2, node: { n: 'events', a: [...], c: [{ n: 'event', a: [['name', 'onload'], ...], c: [...] }] } }] }
const isObject = (value) => value !== null && typeof value === 'object';
const canonical = (value) => JSON.stringify(value, (key, part) => (isObject(part) && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));
const DRAWN = new Set(['id', 'uniqueid', 'handleruniqueid']);
const isPair = (value) => Array.isArray(value) && value.length === 2 && typeof value[0] === 'string';
// Whether `more` has all of `one`: a saved part has what was added of it, under ids of its own (a run draws others every time) and with the values the SDK fills in.
const isDrawn = (one) => isPair(one) && DRAWN.has(one[0].toLowerCase());
function has(more, one) {
  if (Array.isArray(one)) return Array.isArray(more) && (isPair(one) || !one.every(isPair) ? one.length === more.length && one.every((part, i) => has(more[i], part)) : one.every((pair) => isDrawn(pair) || more.some((other) => isPair(other) && has(other, pair))));
  if (!isObject(one)) return canonical(more) === canonical(one);
  return isObject(more) && Object.entries(one).every(([name, part]) => DRAWN.has(name.toLowerCase()) || has(more[name], part));
}
const quoted = (kind, one) => `the ${kind} ${one.label || one.name ? `"${one.label || one.name}"` : 'without a name'}`;
function cellLabel({ control, label }) {
  if (!isObject(control)) return label ? `the text "${label}"` : 'a cell without a control';
  if (control.fieldName) return `the field ${control.fieldName}`;
  if (isObject(control.genPage)) return `the page ${control.genPage.pageId}`;
  return control.label ? `the control "${control.label}"` : `a control without a name (${control.classId})`;
}
// An entry of a list: `key` tells it apart from the others of the list (null: nothing does), `label` is what a maker knows it by (null: nothing), and `row` says that it only holds others.
function named(entry) {
  if (isPair(entry)) return { key: `@${entry[0]}`, label: null, member: entry[0] };
  const one = isObject(entry) && isObject(entry.node) ? entry.node : entry;
  if (!isObject(one)) return { key: null, label: null };
  if (typeof one.n === 'string') {
    const given = Object.fromEntries((one.a || []).filter(isPair).map(([name, value]) => [name.toLowerCase(), value]));
    const names = ['name', 'functionname', 'libraryname', 'attribute', 'languagecode'].map((name) => given[name]).filter(Boolean);
    const label = one.n === 'Handler' ? `the handler ${given.functionname || 'without a name'} (${given.libraryname || 'no library'})` : one.n === 'event' ? `the event ${given.name || 'without a name'}${given.attribute ? ` of ${given.attribute}` : ''}` : one.n === 'Library' ? `the library ${given.name || 'without a name'}` : null;
    return { key: `<${one.n}> ${names.join('|')}`, label, member: names.length ? `${one.n} ${names.join(' ')}` : one.n };
  }
  if (Array.isArray(one.cells)) {
    const cells = one.cells.map(named);
    return { key: !cells.length ? 'an empty row' : cells[0].key ? `row ${cells[0].key}` : null, label: cells.map((cell) => cell.label).join(' beside ') || 'an empty row', row: cells.map((cell) => cell.key) };
  }
  // A column has no name of its own: it is known by the sections in it, as a row is by its cells.
  if (Array.isArray(one.sections)) {
    const sections = one.sections.map(named);
    return { key: !sections.length ? 'an empty column' : sections[0].key ? `column ${sections[0].key}` : null, label: sections.map((part) => part.label).join(' beside ') || 'an empty column', row: sections.map((part) => part.key), column: true };
  }
  const label = 'rows' in one ? quoted('section', one) : 'columns' in one ? quoted('tab', one) : 'position' in one ? quoted('tile', one) : 'control' in one || 'colspan' in one ? cellLabel(one) : null;
  const key = one.id || (one.control && one.control.fieldName) || one.name;
  return { key: key ? String(key).toLowerCase() : null, label };
}
/** The names of two lists' entries; a row is the same one where a cell of it is, and a column where a section is. Null where an entry of either has none, or shares it. */
function namesOf(from, to) {
  const lists = [from, to].map((list) => list.map(named));
  for (const row of lists[1]) if (row.row) { const same = lists[0].find((one) => one.row && !one.taken && one.row.some((key) => key && row.row.includes(key))); if (same) { same.taken = true; row.key = same.key; } }
  return lists.every((list) => list.every((one) => one.key) && new Set(list.map((one) => one.key)).size === list.length) ? lists : null;
}

// The label of a part as a maker knows it, whose place in the copy is `control.label`, or `labels.label 1036.description` for the one it has in a language (`labels.label 1036` where that one came or
// went as a whole), also below a longer place.
const LABEL_IN = /(^|\.)labels\.label (\d+)(?:\.description)?$/;
const memberWords = (members) => { const at = members.join('.'); return at === 'control.label' ? 'label' : at.replace(LABEL_IN, '$1label in the language $2'); };
/** The text of a label in a language that came or went as a whole, { n: 'label', a: [['description', 'Name'], ['languagecode', '1036']] }; undefined for anything else. */
function labelText({ kind, from, to }) {
  const one = kind === 'added' ? to : kind === 'removed' ? from : null;
  const node = isObject(one) && isObject(one.node) ? one.node : one;
  const text = isObject(node) && node.n === 'label' ? (node.a || []).filter(isPair).find(([name]) => name.toLowerCase() === 'description') : null;
  return text ? text[1] : undefined;
}

/**
 * [{ text, place, part, name, within, what, kind: 'value' | 'added' | 'removed' | 'order', from, to }]: `what` in words, `name` the innermost part with one and `within` the one around it, `text` the same place in any comparison of this form, and `place` the same by what tells its parts
 * apart: a tab that was given another label is still that tab. In a list whose entries nothing tells apart a step of it is "place 3", which says little once the list has grown. `part` is that of the innermost part with a name.
 */
function differences(before, after, whole = 'the form') {
  const found = [];
  // `at`: { label, outer, members }: the innermost part with a name, the one around it, and the steps below it.
  const note = (at, kind, from, to) => {
    const members = at.members.filter((name) => !['bag', 'a', 'c', 'node', 'n', 'i'].includes(name));
    const part = `${at.label}${at.outer ? ` in ${at.outer}` : ''}`;
    found.push({ text: canonical([...at.trail, ...members]), place: canonical([...at.place, ...members]), part: canonical(at.part), name: at.label, within: at.outer, what: kind === 'order' ? `the order in ${part}${members.length ? ` (${members.join('.')})` : ''}` : `${part}${members.length ? `: its ${memberWords(members)}` : ''}`, kind, from, to });
  };
  const into = (at, one, step, apart = true) => {
    const trail = one.row ? at.trail : [...at.trail, one.label || one.member || step]; // the cells of a row are what differs, and name it
    const place = !apart ? [...at.place, step] : one.row && !one.column ? at.place : [...at.place, one.key || step];
    if (one.label && !one.row) return { trail, place, part: place, label: apart ? one.label : `${one.label} (${step})`, outer: at.label === whole ? null : at.label, members: [] };
    return { ...at, trail, place, members: one.row ? at.members.filter((name) => name !== 'rows') : [...at.members, one.member || String(step)] };
  };
  const entry = (at, one, kind, from, to, step) => {
    if (!one.label) { note({ ...at, place: [...at.place, step || one.key || 'an entry'], members: [...at.members, one.member || 'an entry'] }, kind, from, to); return; }
    // A row of one cell is that cell: it can be taken out of the form with its row or out of it.
    const place = [...at.place, step || (one.row && !one.column && one.row.length === 1 && one.row[0]) || one.key || one.label];
    note({ trail: [...at.trail, one.label], place, part: place, label: step ? `${one.label} (${step})` : one.label, outer: at.label === whole ? null : at.label, members: [] }, kind, from, to);
  };
  const visit = (from, to, at) => {
    if (canonical(from) === canonical(to)) return;
    if (isPair(from) && isPair(to) && from[0] === to[0]) { note(at, 'value', from[1], to[1]); return; }
    if (Array.isArray(from) && Array.isArray(to)) {
      const names = namesOf(from, to);
      if (!names) {
        for (let i = 0; i < Math.max(from.length, to.length); i += 1) {
          const one = named(i < from.length ? from[i] : to[i]);
          if (i >= to.length) entry(at, one, 'removed', from[i], undefined, `place ${i + 1}`);
          else if (i >= from.length) entry(at, one, 'added', undefined, to[i], `place ${i + 1}`);
          else visit(from[i], to[i], into(at, one, `place ${i + 1}`, false));
        }
        return;
      }
      const [was, is] = names.map((list, n) => new Map(list.map((one, i) => [one.key, { one, value: [from, to][n][i] }])));
      for (const [key, { one, value }] of was) if (is.has(key)) visit(value, is.get(key).value, into(at, one, key)); else entry(at, one, 'removed', value, undefined);
      for (const [key, { one, value }] of is) if (!was.has(key)) entry(at, one, 'added', undefined, value);
      const [a, b] = [names[0].filter(({ key }) => is.has(key)), names[1].filter(({ key }) => was.has(key))];
      if (a.some(({ key }, i) => key !== b[i].key)) note(at, 'order', ...[a, b].map((list) => list.map((one) => one.label || one.member || one.key)));
      return;
    }
    if (isObject(from) && isObject(to) && !Array.isArray(from) && !Array.isArray(to)) {
      for (const name of new Set([...Object.keys(from), ...Object.keys(to)])) visit(from[name], to[name], name === 'tabs' || name === 'columns' || name === 'sections' || name === 'cells' ? { ...at, members: at.members } : { ...at, trail: [...at.trail, name], place: [...at.place, name], members: [...at.members, name] });
      return;
    }
    note(at, 'value', from, to);
  };
  visit(before || {}, after || {}, { trail: [], place: [], part: [], label: whole, outer: null, members: [] });
  return found;
}

/**
 * The list without the labels it says twice: a part has its label as its own, and in the XML beside the other languages. The SDK writes the second from the first as it saves, so the first
 * says what is made of it. `name`: what the part's own is called in this list.
 */
const withoutRepeatedLabels = (found, name = 'label') => found.filter((one) => !(/: its label in the language \d+$/.test(one.what)
  && found.some((other) => other.part === one.part && other.what.endsWith(`: its ${name}`) && ((other.kind === one.kind && other.from === one.from && other.to === one.to) || (labelText(one) !== undefined && (one.kind === 'added' ? other.from === undefined && other.to === labelText(one) : other.to === undefined && other.from === labelText(one)))))));

module.exports = { differences, has, named, labelText, withoutRepeatedLabels };
