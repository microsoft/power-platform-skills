'use strict';
// The totals of a verification, said by the verify command and by a build's own verify in the same words.

// The kinds whose warning stands in the place of the check it is about: the key or the rule is there, and something about it is to be known.
const CHECKS_THAT_WARN = new Set(['alternate-key', 'business-rule', 'managed-rule']);

/**
 * How many of a report's checks there are and how many are present, and how many of its lines warn. A line that is there only to warn (something differs
 * from the spec: form-content-checks.js, setting-checks.js) is no check of its own, so an app keeps its total however many warnings it gets. An alternate
 * key whose index is not ready warns too, and so does a business rule with a value that does nothing (rule-value-checks.js): each is a check.
 */
function verifyCounts({ checks, missing }) {
  const total = checks.filter((c) => !c.warning || CHECKS_THAT_WARN.has(c.kind)).length;
  const warnings = checks.filter((c) => c.warning).length;
  return { total, present: total - missing.length, text: `${total - missing.length}/${total} present${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}` };
}

module.exports = { verifyCounts };
