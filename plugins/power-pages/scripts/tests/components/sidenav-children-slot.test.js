'use strict';

/**
 * Static source assertions for SideNav.tsx's `children` app-shell pattern.
 *
 * Background: shadcn `<SidebarInset>` uses CSS `peer-data-*` selectors that
 * only resolve when it is the immediate DOM sibling of `<Sidebar>` inside the
 * same `<SidebarProvider>`. SideNav must render BOTH halves (`<Sidebar>` and
 * `<SidebarInset>{children}</SidebarInset>`) as siblings, in both the
 * provider-owned path AND the `disableProvider` path, whenever `children` are
 * provided. Without this the `<SidebarInset>` peer-CSS chain is detached and
 * agents reliably hit "site does not load" / "content pushed to extreme right"
 * bugs (the root cause documented in CHANGELOG 2026-06-22).
 *
 * We assert against the on-disk source rather than rendering, because:
 *   - the power-pages test runner is plain `node:test` (no TSX transpile, no
 *     React/JSDOM in deps), and
 *   - the regression class is purely structural — if these tokens are in the
 *     file in the right shape, the runtime behavior follows.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SIDENAV_PATH = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'components',
  'react',
  'oob_components',
  'SideNav.tsx',
);

const src = fs.readFileSync(SIDENAV_PATH, 'utf8');

test('SideNav imports SidebarInset from the shadcn sidebar barrel', () => {
  // Tolerate any whitespace/ordering inside the import braces.
  const importBlockMatch = src.match(
    /import\s*\{[^}]*\}\s*from\s*["']@\/components\/ui\/sidebar["'];?/,
  );
  assert.ok(
    importBlockMatch,
    'SideNav.tsx must import from "@/components/ui/sidebar"',
  );
  assert.match(
    importBlockMatch[0],
    /\bSidebarInset\b/,
    'SidebarInset must be in the shadcn sidebar import barrel',
  );
});

test('SideNav declares children / insetClassName / insetProps on OOBSideNavProps', () => {
  assert.match(
    src,
    /children\?:\s*React\.ReactNode/,
    'OOBSideNavProps must declare `children?: React.ReactNode`',
  );
  assert.match(
    src,
    /insetClassName\?:\s*string/,
    'OOBSideNavProps must declare `insetClassName?: string`',
  );
  // insetProps should be Omit<ComponentProps<typeof SidebarInset>, 'className' | 'children'>
  assert.match(
    src,
    /insetProps\?:\s*Omit<\s*React\.ComponentProps<\s*typeof\s+SidebarInset\s*>/,
    'OOBSideNavProps must declare `insetProps?: Omit<React.ComponentProps<typeof SidebarInset>, ...>`',
  );
});

test('SideNav destructures the new props in its component signature', () => {
  // Look for the three identifiers appearing as standalone destructure entries
  // (i.e. followed by a comma or whitespace then comma) somewhere in the file.
  assert.match(
    src,
    /\bchildren,\s*\n/,
    'SideNav component must destructure `children` from props',
  );
  assert.match(
    src,
    /\binsetClassName,\s*\n/,
    'SideNav component must destructure `insetClassName` from props',
  );
  assert.match(
    src,
    /\binsetProps,\s*\n/,
    'SideNav component must destructure `insetProps` from props',
  );
});

test('SideNav conditionally renders <SidebarInset>{children}</SidebarInset> when children are provided', () => {
  // Must appear AT LEAST twice — once in the `disableProvider` branch, once in
  // the `<SidebarProvider>` branch — both paths need the inset sibling so the
  // peer-CSS resolves regardless of who owns the provider.
  const insetRenderPattern = /<SidebarInset\b[\s\S]*?>\s*\{children\}\s*<\/SidebarInset>/g;
  const matches = src.match(insetRenderPattern) ?? [];
  assert.ok(
    matches.length >= 2,
    `SideNav.tsx must render <SidebarInset>{children}</SidebarInset> in BOTH the disableProvider branch AND the SidebarProvider branch (found ${matches.length} occurrence(s); expected >= 2)`,
  );
});

test('SideNav guards SidebarInset rendering on `children !== undefined`', () => {
  // Verifying we did not unconditionally always render an inset (which would
  // produce a stray <main> in the no-children backward-compat path).
  // Tolerate either `children !== undefined ?` (in the provider branch via ternary)
  // or `children !== undefined ? (` (in the disableProvider branch).
  const guardPattern = /children\s*!==\s*undefined\s*\?/g;
  const guards = src.match(guardPattern) ?? [];
  assert.ok(
    guards.length >= 2,
    `SideNav.tsx must guard <SidebarInset> rendering on \`children !== undefined\` in BOTH branches (found ${guards.length} guard(s); expected >= 2)`,
  );
});

test('SideNav still returns sidebarTree alone when children are NOT provided (backward compat)', () => {
  // Both branches must keep a path that renders just the sidebar (without an inset)
  // for the no-children case. Look for either the disableProvider early-return
  // path keeping `sidebarTree` as the falsy ternary branch, or a `: null` in the
  // provider branch.
  assert.match(
    src,
    /:\s*\(\s*sidebarTree\s*\)\s*;/,
    'disableProvider branch must still return `sidebarTree` alone (no inset) when children are not provided',
  );
  assert.match(
    src,
    /:\s*null\s*}\s*\n\s*<\/SidebarProvider>/,
    'SidebarProvider branch must render `null` (no SidebarInset) when children are not provided',
  );
});
