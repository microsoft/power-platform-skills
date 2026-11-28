'use strict';

// PROTOTYPE (parser-versus-lexer study). The icon-import hook's question (hooks/validate-icon-imports.js) asked of the parse alone: which names does the page import from
// @fluentui/react-icons, and does it reach the module in a form whose member names no import lists (namespace, default, require, import())?

const { parsePage, unwrap } = require('./parse.js');

const ICON_MODULE = '@fluentui/react-icons';

function isIconModule(ts, node) {
  return Boolean(node) && ts.isStringLiteralLike(node) && node.text === ICON_MODULE;
}

/**
 * @returns {{ parses: boolean, names: string[], unsupported: string[] }}
 */
function iconsAst(ts, src, options = {}) {
  const text = String(src == null ? '' : src);
  const page = parsePage(ts, text, options);
  if (!page.parses) return { parses: false, names: [], unsupported: [] };
  const names = [];
  const unsupported = new Set();
  for (const st of page.sf.statements) {
    if (!ts.isImportDeclaration(st) || !isIconModule(ts, st.moduleSpecifier) || !st.importClause) continue;
    const clause = st.importClause;
    if (clause.name) unsupported.add('default import');
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) unsupported.add('namespace import');
    if (bindings && ts.isNamedImports(bindings)) {
      // The EXPORTED name is the one verified-icons.txt lists: `import { AddRegular as Add }` imports AddRegular. `import { type X }` is skipped, as the hook does.
      for (const el of bindings.elements) if (!el.isTypeOnly) names.push((el.propertyName || el.name).text);
    }
  }
  const visit = (node) => {
    if (ts.isCallExpression(node) && node.arguments.length > 0 && isIconModule(ts, node.arguments[0])) {
      const callee = unwrap(ts, node.expression);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) unsupported.add('dynamic import()');
      else if ((ts.isIdentifier(callee) && callee.text === 'require') || (ts.isPropertyAccessExpression(callee) && callee.name.text === 'require')) unsupported.add('CommonJS require');
    }
    ts.forEachChild(node, visit);
  };
  visit(page.sf);
  const order = ['namespace import', 'default import', 'CommonJS require', 'dynamic import()'];
  return { parses: true, names, unsupported: order.filter((k) => unsupported.has(k)) };
}

module.exports = { iconsAst, ICON_MODULE };
