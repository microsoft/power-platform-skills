'use strict';
// The pure App Spec contract half of scripts/host/bpf-settlement.js, which re-exports these names.
const { ACTIVE, DRAFT } = require('./workflow-states.js');

const MAX_DESCRIPTION = 2000;
const KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
// `securityRoles` is granted by the build from the stored backing table this module returns, never written here.
const FLOW_KEYS = ['name', 'entity', 'reconcile', 'description', 'status', 'order', 'stages', 'securityRoles'];
const STAGE_KEYS = ['key', 'name', 'entity', 'steps'];
const STEP_KEYS = ['key', 'name', 'field', 'required'];

const lc = (v) => String(v == null ? '' : v).toLowerCase();
const tableOf = (flow) => lc(flow && flow.entity);
const nonempty = (s) => typeof s === 'string' && s.trim().length > 0;

// ---------------------------------------------------------------------------------------------------------------
// The declaration.

function validateDeclaredBpf(flow) {
  const errors = [];
  if (!flow || typeof flow !== 'object' || Array.isArray(flow)) return ['a declared process flow must be an object'];
  for (const k of Object.keys(flow)) if (!FLOW_KEYS.includes(k)) errors.push(`"${k}" is not managed on a declared process flow`);
  if (!nonempty(flow.name)) errors.push('name is required');
  if (!nonempty(flow.entity)) errors.push('entity is required');
  if (flow.description !== undefined && (typeof flow.description !== 'string' || flow.description.length > MAX_DESCRIPTION)) {
    errors.push(`description must be text of at most ${MAX_DESCRIPTION} characters`);
  }
  if (flow.order !== undefined && !(Number.isInteger(flow.order) && flow.order >= 0)) errors.push('order must be a whole number of 0 or more');
  if (flow.status !== undefined && flow.status !== ACTIVE && flow.status !== DRAFT) errors.push('status must be Active or Draft');
  if (flow.stages === undefined) return errors;
  if (!Array.isArray(flow.stages) || !flow.stages.length) return [...errors, 'stages, when given, must list at least one stage'];
  const stageKeys = new Set();
  flow.stages.forEach((st, i) => {
    const at = `stages[${i}]`;
    if (!st || typeof st !== 'object' || Array.isArray(st)) { errors.push(`${at} must be an object`); return; }
    for (const k of Object.keys(st)) {
      if (!STAGE_KEYS.includes(k)) errors.push(`${at}: "${k}" is not managed (branching, stage actions and other stage settings are refused)`);
    }
    if (typeof st.key !== 'string' || !KEY_RE.test(st.key)) errors.push(`${at}: a declared stage needs a key (letters, digits, "_", "-", "."; at most 64)`);
    else if (stageKeys.has(st.key)) errors.push(`${at}: the stage key "${st.key}" is used twice`);
    else stageKeys.add(st.key);
    if (!nonempty(st.name)) errors.push(`${at}: name is required`);
    if (st.entity !== undefined && lc(st.entity) !== tableOf(flow)) errors.push(`${at}: a stage on another table is not managed`);
    if (!Array.isArray(st.steps)) { errors.push(`${at}: steps must be a list`); return; }
    const stepKeys = new Set();
    st.steps.forEach((p, j) => {
      const sat = `${at}.steps[${j}]`;
      if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`${sat} must be an object`); return; }
      for (const k of Object.keys(p)) if (!STEP_KEYS.includes(k)) errors.push(`${sat}: "${k}" is not managed`);
      if (typeof p.key !== 'string' || !KEY_RE.test(p.key)) errors.push(`${sat}: a declared step needs a key`);
      else if (stepKeys.has(p.key)) errors.push(`${sat}: the step key "${p.key}" is used twice in its stage`);
      else stepKeys.add(p.key);
      if (!nonempty(p.name)) errors.push(`${sat}: name is required`);
      if (!nonempty(p.field)) errors.push(`${sat}: field is required`);
      if (p.required !== undefined && typeof p.required !== 'boolean') errors.push(`${sat}: required must be true or false`);
    });
  });
  return errors;
}

module.exports = {
  lc,
  tableOf,
  nonempty,
  validateDeclaredBpf,
};
