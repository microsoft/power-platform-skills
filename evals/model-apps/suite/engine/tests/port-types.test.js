'use strict'; // @test area=engine-core layer=unit kind=guard
// The port typedefs are types a consumer can use, not prose: a small TypeScript consumer imports them from the port modules and is
// type-checked (no emit) with the compiler the plugin vendors. It narrows a `records` port on `writes` and calls each branch's own
// write methods — and is refused the other branch's — and reads and writes a workspace through the SDK's WorkspaceStorage
// signatures. Any typedef that drifts back to `object` or `unknown[]` arguments fails here.
//
// The vendored compiler is TypeScript's `lib/typescript.js` alone, without its `lib.*.d.ts` files, so the check runs with
// `noLib` and the few global types the consumer needs (MINIMAL_LIB). The port modules are plain JavaScript read with `allowJs`:
// only the consumer is checked, the modules supply their JSDoc types.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadVendoredTypeScript } = require('../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');

const PORTS = path.join(PLUGIN_ROOT, 'engine', 'ports');
const CONSUMER = path.join(PORTS, '__consumer__.ts');
const LIB = path.join(PORTS, '__lib__.d.ts');

const MINIMAL_LIB = `
interface Array<T> { length: number; [n: number]: T; }
interface ReadonlyArray<T> { readonly length: number; readonly [n: number]: T; }
interface Boolean {} interface Function {} interface CallableFunction {} interface NewableFunction {} interface IArguments {}
interface Number {} interface Object {} interface RegExp {} interface String {} interface Symbol {}
interface PromiseLike<T> { then<A = T, B = never>(onfulfilled?: ((value: T) => A | PromiseLike<A>) | null, onrejected?: ((reason: any) => B | PromiseLike<B>) | null): PromiseLike<A | B>; }
interface Promise<T> { then<A = T, B = never>(onfulfilled?: ((value: T) => A | PromiseLike<A>) | null, onrejected?: ((reason: any) => B | PromiseLike<B>) | null): Promise<A | B>; }
interface Uint8Array { readonly length: number; }
type Awaited<T> = T extends null | undefined ? T : T extends object & { then(onfulfilled: infer F, ...args: infer _): any } ? F extends (value: infer V, ...args: infer _) => any ? Awaited<V> : never : T;
type Partial<T> = { [P in keyof T]?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };
declare var require: any; declare var module: any; declare var exports: any;
`;

const CONSUMER_SOURCE = `
import type { RecordsPort, LeaseHandle, RecordWriteOutcome } from './records.js';
import type { WorkspaceStorage, StorageOpened } from './storage.js';

export async function write(port: RecordsPort, lease: LeaseHandle, bytes: Uint8Array): Promise<RecordWriteOutcome['kind'][]> {
  if (port.writes === 'cas') {
    const created = await port.write('fence/a', bytes, { ifVersion: null });
    const removed = await port.remove('fence/a', { ifVersion: 'v1' });
    const family: 'cas' | 'none' | undefined = port.families.record;
    // @ts-expect-error a compare-and-swap store has no lease writes
    port.replaceUnderLease(lease, 'fence/a', bytes);
    return [created.kind, removed.kind, family === undefined ? 'done' : 'done'];
  }
  const created = await port.createExclusive('fence/a', bytes);
  const replaced = await port.replaceUnderLease(lease, 'fence/a', bytes);
  const removed = await port.removeUnderLease(lease, 'fence/a');
  const family: 'upsert' | 'replace' | 'none' | undefined = port.families.snapshot;
  // @ts-expect-error a store that writes under leases has no compare-and-swap write
  port.write('fence/a', bytes, { ifVersion: null });
  return [created.kind, replaced.kind, removed.kind, family === undefined ? 'done' : 'done'];
}

export async function lease(port: RecordsPort): Promise<number> {
  const outcome = await port.withLease('fence/a', { family: 'record' }, async (handle) => { const h: LeaseHandle = handle; return h ? 42 : 0; });
  // @ts-expect-error no such lease family
  await port.withLease('fence/a', { family: 'fence' }, async () => 0);
  if (outcome.kind === 'held') { const value: number = outcome.value; return value; }
  return 0;
}

export async function workspace(opened: StorageOpened): Promise<boolean> {
  const storage: WorkspaceStorage = opened.storage;
  const text: string | null = await storage.readText(['apply', 'snapshot.json']);
  await storage.writeTextAtomic(['apply', 'snapshot.json'], text ?? '{}');
  await storage.deleteFile(['apply', 'snapshot.json']);
  await storage.deleteByPrefix(['apply']);
  // @ts-expect-error a workspace key has at least one segment
  await storage.readText([]);
  // @ts-expect-error the text written is a string
  await storage.writeTextAtomic(['apply', 'snapshot.json'], new Uint8Array());
  if (storage.ensureContainer) await storage.ensureContainer(['apply']);
  const present: boolean = storage.exists ? await storage.exists(['apply', 'snapshot.json']) : false;
  await opened.release();
  return present;
}
`;

test('the records and storage typedefs type-check a consumer that narrows on writes and uses the workspace signatures', () => {
  const ts = loadVendoredTypeScript();
  const options = {
    noLib: true, allowJs: true, checkJs: false, noEmit: true, strict: true, skipLibCheck: true,
    module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10, target: ts.ScriptTarget.ES2022, types: [],
  };
  const virtual = new Map([[path.normalize(CONSUMER), CONSUMER_SOURCE], [path.normalize(LIB), MINIMAL_LIB]]);
  const read = (file) => virtual.get(path.normalize(file)) ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined);
  const host = {
    getSourceFile: (file, language) => { const text = read(file); return text === undefined ? undefined : ts.createSourceFile(file, text, language, true); },
    getDefaultLibFileName: () => LIB,
    writeFile: () => { throw new Error('noEmit: nothing is written'); },
    getCurrentDirectory: () => PORTS,
    getCanonicalFileName: (file) => file,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (file) => read(file) !== undefined,
    readFile: read,
    directoryExists: (dir) => fs.existsSync(dir),
    getDirectories: () => [],
  };
  const program = ts.createProgram({ rootNames: [CONSUMER, LIB], options, host });
  const consumer = program.getSourceFile(CONSUMER);
  assert.ok(consumer, 'the consumer is part of the program');
  const diagnostics = [
    ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(consumer), ...program.getSemanticDiagnostics(consumer),
  ];
  const text = diagnostics.map((d) => {
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (!d.file || d.start === undefined) return message;
    const { line } = d.file.getLineAndCharacterOfPosition(d.start);
    return `${path.basename(d.file.fileName)}:${line + 1}: ${message}`;
  });
  assert.deepEqual(text, []);
});
