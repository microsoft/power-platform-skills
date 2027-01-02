'use strict';
// Which of a table's declared status reasons (`entities[].statusReasons[]`) a text names. It requires nothing, and is loaded only for a spec that has some.

// Every text a sample row may name one of a table's declared status reasons by, to that reason's place in the list, as a null-prototype map; null
// where the text is two reasons, in two languages, which nothing can decide. A label is one text, or a text per language:
//   "statusReasons": [{ "label": "In Review" }, { "label": { "1031": "Wartet", "1033": "Waiting" } }]   ->   { Wartet: 1, Waiting: 1, 'In Review': 0 }
// A plain label goes before another reason's text in some language, and the later of two equal ones wins, as it always did. This is the one rule for
// every place that looks a reason up: validation and lint, the whole-key check (sample-row-key.js), the loader (entity-provision.js) and the live data plan.
function statusReasonTexts(entity) {
  const labels = ((entity && entity.statusReasons) || []).map(({ label }) => label);
  const plain = Object.create(null);
  const texts = Object.create(null);
  const perLanguage = (label) => label !== null && typeof label === 'object';
  labels.forEach((label, index) => { if (!perLanguage(label)) plain[label] = index; });
  labels.forEach((label, index) => {
    for (const text of perLanguage(label) ? Object.values(label) : []) {
      if (typeof text === 'string' && text.trim()) texts[text] = Object.hasOwn(texts, text) && texts[text] !== index ? null : index;
    }
  });
  return Object.assign(texts, plain);
}
// The rows that name a status reason by a text that is two of the table's reasons, as [{ row, text }].
function ambiguousStatusReasons(entity, rows) {
  if (!rows.some((r) => r && r.statusReason)) return [];
  let texts;
  try { texts = statusReasonTexts(entity); } catch { return []; } // a declaration that cannot be read is refused in its own words
  return rows.flatMap((r, row) => (r && typeof r.statusReason === 'string' && Object.hasOwn(texts, r.statusReason) && texts[r.statusReason] === null ? [{ row, text: r.statusReason }] : []));
}

module.exports = { statusReasonTexts, ambiguousStatusReasons };
