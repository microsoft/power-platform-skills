'use strict';
// The pure App Spec contract half of engine/features/charts/reconcile.js, which re-exports these names.

const CHART_TYPES = ['Column', 'Bar', 'Pie', 'Line'];
// The series aggregates the table's primary id (chartDef). On a GUID only counting is meaningful:
// sum/avg/min/max of a primary key are not a measure anyone asked for, so they are refused here
// rather than written.
const ID_MEASURES = ['count', 'countcolumn'];

const lc = (s) => String(s == null ? '' : s).toLowerCase();

function isDeclaredChart(ch) {
  return !!ch && ch.reconcile === 'declared';
}

/**
 * The plan key of a declared chart that compiles: `<table>/<trimmed name>`. Shared by the planner and the stable create
 * catalog (creates-stable-build.js), so a create is always looked up under the key it was reserved for.
 */
function declaredChartKey(ch) {
  return `${lc(ch && ch.entity)}/${ch && typeof ch.name === 'string' ? ch.name.trim() : ''}`;
}

/**
 * The owned projection of a spec chart. Returns { errors, intent }.
 * `description` and `title` are owned only when the spec sets them to non-blank text: chartDef
 * emits `|| ''`, and owning that would blank a maker's text.
 */
function compileChartIntent(ch) {
  const errors = [];
  const entity = lc(ch && ch.entity);
  const name = ch && typeof ch.name === 'string' ? ch.name.trim() : '';
  if (!entity) errors.push('entity is required');
  if (!name) errors.push('name is required');
  if (!CHART_TYPES.includes(ch && ch.chartType)) errors.push(`chartType must be one of ${CHART_TYPES.join('|')}`);
  const groupBy = lc(ch && ch.groupBy);
  if (!groupBy) errors.push('groupBy is required');
  const measure = ch && ch.measure !== undefined ? lc(ch.measure) : 'count';
  if (!ID_MEASURES.includes(measure)) errors.push(`measure must be one of ${ID_MEASURES.join('|')}`);
  if (errors.length) return { errors, intent: null };
  const intent = {
    key: declaredChartKey(ch),
    entity,
    name,
    chartType: ch.chartType,
    category: { attribute: groupBy },
    series: { attribute: `${entity}id`, aggregate: measure },
  };
  if (typeof ch.description === 'string' && ch.description.trim()) intent.description = ch.description.trim();
  if (typeof ch.title === 'string' && ch.title.trim()) intent.title = ch.title.trim();
  return { errors, intent };
}

module.exports = {
  CHART_TYPES,
  ID_MEASURES,
  lc,
  isDeclaredChart,
  declaredChartKey,
  compileChartIntent,
};
