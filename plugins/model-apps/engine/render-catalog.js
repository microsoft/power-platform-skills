'use strict';
// Render the operation catalogue - what a profile allows, with these capabilities and rollout flags - as markdown. It shows how
// skill text and tool definitions could be generated from the registry instead of written by hand: the same `describe()` answer
// a host gets is turned into prose, so the two cannot drift. Deterministic: the same inputs give the same bytes.
// Staged: no command, hook or skill runs it yet; only scripts/tests/engine-profiles.test.js does.

const { createEngine, CAPABILITIES } = require('./index.js');

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/** @param {ReturnType<ReturnType<typeof createEngine>['describe']>} description */
function renderDescription(description) {
  const lines = [];
  lines.push(`# Model-apps operations \u2014 ${description.profile.name} profile`, '');
  lines.push(description.profile.summary, '');
  lines.push(`Capabilities supplied by this host: ${description.capabilities.length ? description.capabilities.map((c) => `\`${c}\``).join(', ') : 'none'}.`, '');
  lines.push('| Operation | What it does | Changes anything | Needs |', '|---|---|---|---|');
  for (const op of description.operations) {
    const needs = [
      ...(op.native ? ['the host\'s ports, given with each call'] : []),
      ...op.capabilities.map((c) => `\`${c}\``),
      ...op.conditionalCapabilities.map((c) => `\`${c.capability}\` when ${c.when}`),
    ];
    lines.push(`| \`${op.id}\` | ${cell(op.summary)} | ${op.mutates ? 'yes' : op.publishes ? 'files in the output folder' : 'no'} | ${needs.length ? cell(needs.join('; ')) : '\u2014'} |`);
  }
  // The names the profile decides that no host can call through the engine: shown apart, so an 'on' cell never reads as callable.
  if ((description.policyOnly || []).length) {
    lines.push('', 'Decided by this profile but not callable through the engine (a host runs them through a writer of its own; a call is refused `OPERATION_NOT_CALLABLE`):', '');
    for (const p of description.policyOnly) lines.push(`- \`${p.id}\` \u2014 ${p.cell}: ${cell(p.reason)}`);
  }
  for (const op of description.operations) {
    lines.push('', `## \`${op.id}\``, '', op.summary, '');
    if (op.features === 'spec') lines.push('Every App Spec feature the spec uses must be allowed (see the feature list below).', '');
    for (const v of op.refusedVariants || []) lines.push(`Not offered under this profile: \`${v.id}\`, when ${cell(v.when)} \u2014 ${v.cell}: ${cell(v.reason)}.`, '');
    for (const s of op.missingServices || []) lines.push(`Not offered by this host when ${cell(s.when)}: it needs the \`${s.service}\` engine service.`, '');
    lines.push('| Input | Type | Required | Description |', '|---|---|---|---|');
    for (const [name, property] of Object.entries(op.input.properties)) {
      const type = property.enum ? property.enum.map((v) => `\`${v}\``).join(' \\| ') : Array.isArray(property.type) ? property.type.join(' \\| ') : property.type;
      lines.push(`| \`${name}\` | ${type} | ${op.input.required.includes(name) ? 'yes' : 'no'} | ${cell(property.description)} |`);
    }
  }
  lines.push('', '## App Spec features allowed', '');
  for (const feature of description.features) lines.push(`- \`${feature.key}\` \u2014 ${feature.summary}`);
  return lines.join('\n') + '\n';
}

/**
 * @param {string} profile the name of a registered profile (engine/profiles/index.js)
 * @param {{ capabilities?: string[], rollout?: Record<string, boolean> }} [options] default: every capability and the legacy delegates, no rollout flag on
 */
function renderCatalog(profile, options = {}) {
  const capabilities = options.capabilities || [...CAPABILITIES, 'legacy'];
  // describe() reads the capability names, never the ports, so a host that has them is described with no ports at all. It reads
  // only WHICH engine services were given, never calls one, so a host that has every service is described with stand-ins: a
  // parser that is never run and a version that is never compared.
  const services = { url: { parse() { throw new Error('render-catalog: the stand-in URL service is never run'); } }, facts: { pluginVersion: '0.0.0' } };
  return renderDescription(createEngine({ legacy: {} }, { profile, capabilities, services, rollout: options.rollout || {} }).describe());
}

module.exports = { renderCatalog, renderDescription };
