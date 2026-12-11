'use strict';

// Runs the client-side script of templates/security-review-report.html in a vm with a
// minimal DOM stub, so tests can assert on the markup the browser would build without
// launching one. The stub supports exactly what the template's script touches at load:
// getElementById(...).innerHTML, querySelectorAll(...).forEach, addEventListener.

const vm = require('node:vm');

function runReviewTemplate(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (!scripts.length) throw new Error('No inline script found in the rendered template');
  const nodes = {};
  const element = () => ({ innerHTML: '', addEventListener() {}, setAttribute() {}, classList: { add() {}, remove() {}, toggle() {} } });
  const document = {
    getElementById(id) {
      if (!nodes[id]) nodes[id] = element();
      return nodes[id];
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
  };
  vm.runInNewContext(scripts[scripts.length - 1], { document, window: { scrollTo() {} } });
  return {
    sidebar: nodes.sidebar ? nodes.sidebar.innerHTML : '',
    content: nodes.contentRoot ? nodes.contentRoot.innerHTML : '',
  };
}

module.exports = { runReviewTemplate };
