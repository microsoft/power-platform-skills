'use strict';
// The pages of memory-budget.test.js's pages-check cases, and the in-process reading of what the check keeps live while it reads them.
//
// Every reading here and in helpers/page-read-sampler.js is taken in a Node started with MEASURING_NODE_FLAGS. V8 optimises a hot
// function on a background thread, and the job holds the function, and through it the scope it was made in, until the main thread
// installs the result at its next interrupt check. The lexer's inner functions (engine/features/pages/source-literals.js lexInto) are
// made once per page and capture its arrays of one element per character of the page - on a 64-bit Node, eight bytes per character
// of a source held in one byte. Some unflagged Node 22 runs showed a spike at the 37th read. The snapshot and optimization trace point
// to V8 temporarily retaining an earlier source and its scanner arrays. Disabling concurrent recompilation removed that spike in these
// tests. That source and two of those arrays (2 MiB each for a 256,000-character page) are 0.43x of all 40 sources on top of the
// 0.03x the check itself keeps, so a check that keeps no source read 0.46x. Without the flag, Node 20 and 26 read 0.03x to 0.06x there.
// With --no-concurrent-recompilation V8 optimises the same functions on the main thread: Node 20, 22 and 26 then read 0.02x to
// 0.04x at the highest late read, and a check that keeps every source reads 0.77x to 1.02x. The flag is read when the process starts
// (v8.setFlagsFromString changes nothing later), so the in-process reading runs in a child started with it.
const { spawnSync } = require('node:child_process');

const MEASURING_NODE_FLAGS = ['--no-concurrent-recompilation'];

// Every page's text differs, so V8 cannot share one string between them. Two kinds of page: ordinary pages, and pages each naming one
// long navigation key - a key cut from a page's text by a regular expression is a slice that keeps the whole text alive, so a check
// that kept the keys it read would keep every page.
const PAGE_START = "import * as React from 'react';\nexport default function KitchenPage() { return <div>Kitchen</div>; }\n";
const PAGE_CHARS = 256000;
const filler = (i, length) => String(i).repeat(Math.ceil(length / String(i).length)).slice(0, length);
const PAGE_KINDS = {
  'ordinary pages': (i) => `${PAGE_START}/* page ${i} ${filler(i, PAGE_CHARS)} */\n`,
  'pages naming one long key': (i) => `${PAGE_START}function go() { Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_k${i}_${filler(i, PAGE_CHARS).replace(/\d/g, (d) => 'abcdefghij'[d])}" }); }\n`,
};

// Run in the child: the check on the command line's route (pageCheck: 'streaming') over 40 pages of one kind, read through a files port
// that, before each read, records the heap and external memory left after a full collection, less what was left before the check.
// One copy of all the decoded sources is measured first, the same way, to judge the readings against.
function lateRetention(sourceOf) {
  const { refuseParserlessReader } = require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js');
  const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');
  const { utf8Port } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/utf8.js');
  const live = () => { global.gc(); global.gc(); const { heapUsed, external } = process.memoryUsage(); return heapUsed + external; };
  const pages = 40;
  const decoder = utf8Port();
  let texts = Array.from({ length: pages }, (_, i) => decoder.decodeFatal(Buffer.from(sourceOf(i))));
  const chars = texts.reduce((sum, text) => sum + text.length, 0);
  const all = live();
  texts = null;
  const before = live();
  const copy = all - before;
  const readings = [];
  const files = {
    appSource: (appDir, codeFile) => `${appDir}/${codeFile}`,
    readBytes: (file) => {
      readings.push(live() - before);
      return Buffer.from(sourceOf(Number(/Page(\d+)\.tsx$/.exec(file)[1])));
    },
  };
  const spec = { pages: Array.from({ length: pages }, (_, i) => ({ key: `page${i}`, name: `Page ${i}`, source: { kind: 'tsx', codeFile: `Page${i}.tsx` } })) };
  const pagesRun = { spec, opts: { appDir: 'app' }, callInputs: { ports: { pageViews: createPageViews(), files, utf8: decoder }, pageCheck: 'streaming' } };
  refuseParserlessReader(pagesRun);
  return { chars, copy, readings };
}

// { chars, copy, readings } for one kind of page, read in a child Node started with MEASURING_NODE_FLAGS (and --expose-gc).
function measurePageCheckRetention(kind) {
  if (!Object.hasOwn(PAGE_KINDS, kind)) throw new Error(`no such kind of page: ${kind}`);
  const child = spawnSync(process.execPath, [...MEASURING_NODE_FLAGS, '--expose-gc', __filename, kind], { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 16 * 1048576 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`the reading child exited ${child.status} (${child.signal || 'no signal'}): ${String(child.stderr).slice(-2000)}`);
  return JSON.parse(child.stdout.trim().split('\n').pop());
}

if (require.main === module) {
  process.stdout.write(`${JSON.stringify(lateRetention(PAGE_KINDS[process.argv[2]]))}\n`);
}

module.exports = { MEASURING_NODE_FLAGS, PAGE_KINDS, measurePageCheckRetention };
