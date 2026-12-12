'use strict';
/* The two esbuild plugins this build hands the SDK build (build-sdk.js buildSdk `stubPlugin`, `workspaceSourcePlugin`). They are a
 * module of their own, not written inline in build.js. Each uses only Node's built-ins and the file system. */
const fs = require('node:fs');
const path = require('node:path');
const { stubFilter } = require('./sdk-package.js');

// Transitive deps that are pulled in by the SDK's designer packages (which the headless SDK DOES
// use for form/app/command serialization) but that are themselves pure UI / routing / telemetry /
// localization infra never executed on our headless serialize/push path. They read browser globals
// at import, bloat the bundle by ~10x, and some embed ownership metadata that must not ship in a
// public repo. Stub them to chainable no-ops (same mechanism the shell-auth stub always used). The
// SDK's designer and API packages and the third-party libraries it calls (graphql, lodash, axios,
// uuid, crypto-js, xmldom) are deliberately NOT stubbed - the headless path genuinely uses them.
// Which packages: sdk-package.js, which joins the stubbed names to the scope the checkout's SDK package has.
function stubPlugin(scope) {
  const STUB_RE = stubFilter(scope);
  return {
    name: 'stub-shell-auth',
    setup(build) {
      build.onResolve({ filter: STUB_RE }, (a) => ({ path: a.path, namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        // A chainable no-op that satisfies EVERY import interop esbuild emits for a stubbed module:
        //   const x = require('pkg'); x.foo; x(); new x();            (CJS require + property access)
        //   import x from 'pkg'; new x.default();                     (esbuild __toESM default interop)
        //   import { named } from 'pkg';                              (esbuild __copyProps named interop)
        // `chain` is a callable+constructable Proxy that returns itself for any property. The module's
        // export is a *function* whose [[Prototype]] is `chain`, so (a) it is itself callable/
        // constructable and (b) any property access - including on __toESM's prototype-inheriting
        // target - resolves through `chain`. `.default` (= the module export) stays constructable, so
        // `new x.default()` no longer throws "not a constructor".
        contents: `
        var chain = new Proxy(function () { return chain; }, {
          get: function (_t, k) { if (k === '__esModule') return false; if (k === Symbol.toPrimitive) return function () { return ''; }; return chain; },
          apply: function () { return chain; },
          construct: function () { return {}; }
        });
        var mod = function () { return chain; };
        Object.setPrototypeOf(mod, chain);
        module.exports = mod;
      `,
        loader: 'js',
      }));
    },
  };
}

// Resolves the monorepo's own packages to their TypeScript sources (`--from-src`). The package graph is read from the
// monorepo's project list, so a package is found by name wherever it lives; its built entry (`lib/x.js`, `lib-cjs/x.js`,
// a root `index.js`) maps to the matching file under `src/`. A package that is not checked out fails the build by name
// rather than being silently skipped.
function workspaceSourcePlugin(root) {
  const rushText = fs.readFileSync(path.join(root, 'rush.json'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const folders = new Map(JSON.parse(rushText).projects.map((p) => [p.packageName, p.projectFolder]));
  const first = (candidates) => candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
  return {
    name: 'workspace-src',
    setup(build) {
      build.onResolve({ filter: /^@[^/]+\/[^/]+/ }, (args) => {
        const m = /^(@[^/]+\/[^/]+)(?:\/(.*))?$/.exec(args.path);
        const folder = m && folders.get(m[1]);
        if (!folder) return undefined;
        const pkgDir = path.join(root, folder);
        if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
          return { errors: [{ text: `workspace package ${m[1]} is not checked out (${folder})` }] };
        }
        let sub = m[2];
        if (!sub) sub = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).main || 'index.js';
        sub = sub.replace(/^\.\//, '').replace(/\/$/, '').replace(/\.js$/, '');
        sub = /^(lib|lib-cjs)(\/|$)/.test(sub) ? sub.replace(/^(lib|lib-cjs)/, 'src') : `src/${sub}`;
        const base = path.join(pkgDir, sub);
        const hit = first([`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx'), `${base}.js`]);
        if (!hit) return { errors: [{ text: `no source for ${args.path} under ${folder}` }] };
        return { path: hit };
      });
    },
  };
}

module.exports = { stubPlugin, workspaceSourcePlugin };
