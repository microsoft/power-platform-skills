'use strict';
// The contract of the `pageViews` port (engine/ports/page-views.js), as cases each implementation must pass: the Node host's set
// (scripts/host/typescript-views.js) and the in-memory one (helpers/memory-page-views.js), by tests/page-views-port.test.js. A case
// is handed `views()`, which answers a fresh port of the implementation under test. Every case brings its own parser where it needs
// one to be absent (`loadParser`) or to be a particular one (`ts`), so it holds whatever loader the set was made with.

const assert = require('node:assert/strict');
const { blankNonCodePreservingTemplateExpressions } = require('../../../../../../plugins/model-apps/engine/features/pages/source-literals.js');

const CALL = 'navigateTo({pageType:"generative", pageId:"PAGEREF_detail"});';
const page = (snippet) => `import * as React from "react";\n${snippet}\nexport default function Page() {\n  ${CALL}\n  return null;\n}\n`;
// A page on which the lexer guesses nothing; one on which it guesses and TypeScript parses with no diagnostic (an interface's generic
// call signature, read by the lexer as an element whose text runs on); the same with a diagnostic after it; and a JSX attribute string
// after trivia that holds a backslash, which TypeScript and other compilers end at different quotes.
const PLAIN = page('const label = "a/b";');
const GUESSED = page('interface Api { <U>(x: U): U; }');
const BROKEN = page('interface Api { <U>(x: U): U; }\nconst = ;');
const JSX_ATTRIBUTE = page("const e = <C x= 'a\\'b' />;");

const lexerKeep = (src) => blankNonCodePreservingTemplateExpressions(src);
const noParser = () => {
  const calls = [];
  const loadParser = () => {
    calls.push('load');
    throw Object.assign(new Error('no parser here'), { code: 'PAGE_PARSER_UNAVAILABLE' });
  };
  return { loadParser, calls };
};

const PAGE_VIEWS_CASES = Object.freeze([
  {
    name: 'a page the lexer reads with no guess: its own view, no frontier, no views, and no parser asked for',
    run({ views }) {
      const { loadParser, calls } = noParser();
      const answer = views().guessedPageViews(PLAIN, { loadParser });
      assert.deepEqual(answer, { keep: lexerKeep(PLAIN), frontier: null, views: null, tooDeep: false });
      assert.deepEqual(calls, []);
    },
  },
  {
    name: 'a guess the parser settles: the lexer\'s view and frontier, and the parser\'s views in the lexer\'s format, the call code in them',
    run({ views }) {
      const answer = views().guessedPageViews(GUESSED);
      assert.equal(answer.keep, lexerKeep(GUESSED));
      assert.deepEqual(answer.frontier, { at: GUESSED.indexOf('<U>'), kind: 'generic' });
      assert.equal(answer.tooDeep, false);
      assert.ok(answer.views, 'the parser settles the guess');
      for (const view of [answer.views.keep, answer.views.literal]) assert.equal(view.length, GUESSED.length);
      const at = GUESSED.indexOf(CALL);
      assert.equal(answer.views.keep.slice(at, at + 'navigateTo({pageType:'.length), 'navigateTo({pageType:');
      assert.equal(answer.views.keep.slice(at + CALL.indexOf('"generative"'), at + CALL.indexOf('"generative"') + 12), '"          "', 'a string body is blank');
    },
  },
  {
    name: 'a guess on a page the parser reports a diagnostic on: the frontier stands and there are no views',
    run({ views }) {
      const answer = views().guessedPageViews(BROKEN);
      assert.deepEqual(answer.frontier, { at: BROKEN.indexOf('<U>'), kind: 'generic' });
      assert.equal(answer.views, null);
      assert.equal(answer.tooDeep, false);
    },
  },
  {
    name: 'a JSX attribute string after trivia: no parser settles it, so none is asked for, and there are no views',
    run({ views }) {
      const { loadParser, calls } = noParser();
      const answer = views().guessedPageViews(JSX_ATTRIBUTE, { loadParser });
      assert.equal(answer.frontier.kind, 'jsx-attribute');
      assert.equal(answer.views, null);
      assert.deepEqual(calls, []);
    },
  },
  {
    name: 'a guess with no parser to give throws PAGE_PARSER_UNAVAILABLE, and keeps nothing: asked again, it asks again',
    run({ views }) {
      const port = views();
      const { loadParser, calls } = noParser();
      assert.throws(() => port.guessedPageViews(GUESSED, { loadParser }), { code: 'PAGE_PARSER_UNAVAILABLE' });
      assert.throws(() => port.guessedPageViews(GUESSED, { loadParser }), { code: 'PAGE_PARSER_UNAVAILABLE' });
      assert.deepEqual(calls, ['load', 'load']);
    },
  },
  {
    name: 'a call that names `ts` parses with that compiler, and a compiler whose parse throws vouches for nothing',
    run({ views }) {
      const asked = [];
      const ts = { ScriptTarget: { Latest: 99 }, ScriptKind: { TSX: 4 }, createSourceFile: (name) => { asked.push(name); throw new Error('this compiler cannot parse'); } };
      const answer = views().guessedPageViews(GUESSED, { ts });
      assert.deepEqual(asked, ['page.tsx']);
      assert.equal(answer.views, null);
      assert.equal(answer.tooDeep, false);
      assert.deepEqual(answer.frontier, { at: GUESSED.indexOf('<U>'), kind: 'generic' });
    },
  },
  {
    name: 'asked twice about one text, it answers the same',
    run({ views }) {
      const port = views();
      assert.deepEqual(port.guessedPageViews(GUESSED), port.guessedPageViews(GUESSED));
    },
  },
]);

module.exports = { PAGE_VIEWS_CASES, PAGES: Object.freeze({ PLAIN, GUESSED, BROKEN, JSX_ATTRIBUTE }) };
