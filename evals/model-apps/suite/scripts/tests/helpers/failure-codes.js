'use strict';
// The codes a failure keeps for a host that is handed the code without the failure (plugins/model-apps/engine/support/refusal.js
// FAILURE_CODES), GENERATED from the sites of the engine that name a code as they make a failure:
//   - `refusal(message, { code })` of support/refusal.js, in each module that takes it from there (or from the retry policy, which
//     hands the same function on): a literal, or a constant of the module;
//   - a data fix's refusal, `new DataFixRunnerError('CODE', …)`;
//   - a build halt made with a literal code, `new BuildHalt(message, { code: 'code' })`;
//   - a create stop (contract/creates-identity.js CREATE_STOP_CODES), the Power Apps client's four refusals
//     (transport/power-apps-service-client.js), a promotion plan's input (read/promotion-plan.js) and a missing port's refusal
//     (support/required-ports.js PORT_MISSING, read from its source: another plugin ships that module byte for byte).
// A code on the list is carried by MEMBERSHIP (refusal.js listedCode), whoever made the failure that has it; the sites only say
// which words are the engine's own.
// `recordedCodes(engineDir)` answers { given, unresolved }: the list, sorted; and each code named by a constant the scan could not
// find in its file (a refusal's only). redaction-engine-rule.test.js holds FAILURE_CODES to `given`, and `unresolved` to nothing.
//   node scripts/tests/helpers/failure-codes.js            prints the list by site, ready for refusal.js
const fs = require('node:fs');
const path = require('node:path');

// The text of a call from its name to its closing parenthesis — a call often runs over lines. A parenthesis in a string or in the
// text of a template does not end it; an expression inside a template (`${…}`, which may hold strings and templates of its own)
// is code again:
//   refusal(`field security profile "${p.name}": ${bad ? `(${bad.reason})` : ''}`, { code: bad.code }, null)
function callsOf(code, opener) {
  const out = [];
  for (const call of code.matchAll(opener)) {
    let depth = 0;
    let end = call.index + call[0].length - 1;
    // What is being read, innermost last: 'code', a quote character (a string), '`' (a template's text), or a number — the
    // braces open inside a template's expression.
    const within = ['code'];
    for (; end < code.length; end += 1) {
      const c = code[end];
      const mode = within[within.length - 1];
      if (mode === '\'' || mode === '"') {
        if (c === '\\') end += 1;
        else if (c === mode) within.pop();
      } else if (mode === '`') {
        if (c === '\\') end += 1;
        else if (c === '`') within.pop();
        else if (c === '$' && code[end + 1] === '{') { within.push(0); end += 1; }
      } else if (c === '\'' || c === '"' || c === '`') within.push(c);
      else if (typeof mode === 'number' && c === '{') within[within.length - 1] += 1;
      else if (typeof mode === 'number' && c === '}') { if (mode === 0) within.pop(); else within[within.length - 1] -= 1; }
      else if (c === '(') depth += 1;
      else if (c === ')' && (depth -= 1) === 0) break;
    }
    out.push(code.slice(call.index, end + 1));
  }
  return out;
}
// What follows `code:` in a call, up to the next , } or line end:
//   { code: 'COLUMN_NOT_SECURED' }     { code: SAMPLE_DATA_OUTCOME_UNKNOWN, cause: error }     { code: why ? why.code : 'X' }
const codeExpressions = (call) => [...call.matchAll(/\bcode: ([^,}\n]+)/g)].map(([, expression]) => expression);
const literalsOf = (expression) => [...expression.matchAll(/'([^']+)'/g)].map(([, literal]) => literal);

function sourcesOf(engineDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) { if (entry.name !== 'tests') walk(path.join(dir, entry.name)); } else if (entry.name.endsWith('.js')) out.push(path.join(dir, entry.name));
    }
  };
  walk(engineDir);
  return out.sort();
}

function recordedBySite(engineDir) {
  const sites = { 'a data fix (data/fix-runner.js)': new Set(), 'the build\'s refusals (`refusal`)': new Set(), 'a build halt made with a literal code (transport/halt.js)': new Set() };
  const unresolved = [];
  for (const source of sourcesOf(engineDir)) {
    const code = fs.readFileSync(source, 'utf8');
    for (const match of code.matchAll(/new DataFixRunnerError\(\s*'([^']+)'/g)) sites['a data fix (data/fix-runner.js)'].add(match[1]);
    for (const call of callsOf(code, /new BuildHalt\(/g)) {
      // (A halt written out in a comment — `new BuildHalt(message, { phase, code, recoverable, ...retryFrom(failure, words) })` — is no site.)
      if (/^new BuildHalt\(message, \{ phase, code, recoverable, \.\.\.retryFrom/.test(call)) continue;
      for (const expression of codeExpressions(call)) for (const literal of literalsOf(expression)) sites['a build halt made with a literal code (transport/halt.js)'].add(literal);
    }
    // A module that takes `refusal` from support/refusal.js or the retry policy:
    //   const { refusal } = require('../../support/refusal.js');
    const takesRefusal = /\{[^}]*\brefusal\b[^}]*\}\s*=\s*require\('[^']*(?:support\/refusal|retry-policy)\.js'\)/.test(code);
    for (const call of takesRefusal ? callsOf(code, /\brefusal\(/g) : []) {
      for (const expression of codeExpressions(call)) {
        for (const literal of literalsOf(expression)) sites['the build\'s refusals (`refusal`)'].add(literal);
        // A code named by a constant of the module: `const SAMPLE_DATA_OUTCOME_UNKNOWN = 'SAMPLE_DATA_OUTCOME_UNKNOWN';`
        for (const [name] of expression.matchAll(/\b[A-Z][A-Z0-9_]{3,}\b(?!')/g)) {
          const constant = new RegExp(`const ${name} = '([^']+)'`).exec(code);
          if (constant) sites['the build\'s refusals (`refusal`)'].add(constant[1]);
          else if (!expression.includes(`'${name}'`)) unresolved.push(`${path.relative(engineDir, source)}: ${name}`);
        }
      }
    }
  }
  const client = require(path.join(engineDir, 'transport', 'power-apps-service-client.js'));
  sites['a create stop (contract/creates-identity.js)'] = new Set(require(path.join(engineDir, 'contract', 'creates-identity.js')).CREATE_STOP_CODES);
  sites['the Power Apps client (transport/power-apps-service-client.js)'] = new Set([client.URL_REFUSED, client.METHOD_REFUSED, client.TOKEN_UNAVAILABLE, client.REQUEST_FAILED]);
  // class PromotionPlanInputError: `this.code = 'PROMOTION_PLAN_INPUT_INVALID';`
  sites['a promotion plan\'s input (read/promotion-plan.js)'] = new Set([/this\.code = '([^']+)'/.exec(fs.readFileSync(path.join(engineDir, 'read', 'promotion-plan.js'), 'utf8'))[1]]);
  // `const PORT_MISSING = 'PORT_MISSING';` — read from the source, so the module is neither edited nor loaded for it.
  sites['a missing port (support/required-ports.js)'] = new Set([/const PORT_MISSING = '([^']+)'/.exec(fs.readFileSync(path.join(engineDir, 'support', 'required-ports.js'), 'utf8'))[1]]);
  return { sites, unresolved };
}

function recordedCodes(engineDir) {
  const { sites, unresolved } = recordedBySite(engineDir);
  return { given: [...new Set(Object.values(sites).flatMap((codes) => [...codes]))].sort(), unresolved };
}

if (require.main === module) {
  const { PLUGIN_ROOT } = require('./plugin-root.js');
  const { sites, unresolved } = recordedBySite(path.join(PLUGIN_ROOT, 'engine'));
  const seen = new Set();
  const lines = [];
  for (const [site, codes] of Object.entries(sites)) {
    const fresh = [...codes].sort().filter((code) => !seen.has(code));
    for (const code of fresh) seen.add(code);
    lines.push(`  // ${site}`);
    // Wrapped at about 130 columns, as the list is written in refusal.js.
    let line = ' ';
    for (const code of fresh) {
      if (line.length + code.length + 4 > 132) { lines.push(line); line = ' '; }
      line += ` '${code}',`;
    }
    if (line.trim()) lines.push(line);
  }
  process.stdout.write(`${lines.join('\n')}\n// ${seen.size} codes${unresolved.length ? `; unresolved: ${unresolved.join(', ')}` : ''}\n`);
}

module.exports = { recordedCodes, recordedBySite, callsOf };
