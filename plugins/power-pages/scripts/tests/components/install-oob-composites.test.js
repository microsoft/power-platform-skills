'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  listOobNames,
  listShadcnNames,
  parseCatalogImports,
  resolvePicks,
  installOobComposites,
} = require('../../lib/install-oob-composites');

const { createTempCatalog, createTempProject } = require('./test-helpers');

const formSrc = `import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
export default function Form(){return null}
`;

const dataTableSrc = `import { cn } from '@/lib/utils';
import { Table } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
export default function DataTable(){return null}
`;

const listDetailSrc = `import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';
import DataTable from '@/components/oob/DataTable';
export default function ListDetailSplit(){return null}
`;

// shadcn primitive that itself imports a sibling primitive (e.g. form -> label, button).
const formPrimitiveSrc = `import { cn } from '@/lib/utils';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
export const Form = () => null;
`;

function seed(t) {
  return createTempCatalog(t, {
    primitives: [
      { name: 'button' },
      { name: 'input' },
      { name: 'label' },
      { name: 'table' },
      { name: 'card' },
      { name: 'form', source: formPrimitiveSrc },
    ],
    composites: [
      { name: 'Form', source: formSrc },
      { name: 'DataTable', source: dataTableSrc },
      { name: 'ListDetailSplit', source: listDetailSrc },
    ],
  });
}

test('listOobNames and listShadcnNames return sorted basenames', (t) => {
  const root = seed(t);
  assert.deepEqual(listOobNames(root), ['DataTable', 'Form', 'ListDetailSplit']);
  assert.deepEqual(listShadcnNames(root), ['button', 'card', 'form', 'input', 'label', 'table']);
});

test('parseCatalogImports separates ui/, oob/, and hook imports', () => {
  const { ui, oob, hooks } = parseCatalogImports(`${listDetailSrc}import { useIsMobile } from '@/hooks/use-mobile';\n`);
  assert.deepEqual([...ui].sort(), ['card']);
  assert.deepEqual([...oob].sort(), ['DataTable']);
  assert.deepEqual([...hooks], ['use-mobile']);
});

test('resolvePicks computes shadcn union from a single OOB pick', (t) => {
  const root = seed(t);
  const { oobInstallSet, shadcnInstallSet } = resolvePicks({
    picks: [{ name: 'Form' }],
    componentsRoot: root,
  });
  assert.deepEqual([...oobInstallSet].sort(), ['Form']);
  assert.deepEqual([...shadcnInstallSet].sort(), ['button', 'input', 'label']);
});

test('resolvePicks closes transitively across OOB composites', (t) => {
  const root = seed(t);
  const { oobInstallSet, shadcnInstallSet } = resolvePicks({
    picks: ['ListDetailSplit'],
    componentsRoot: root,
  });
  assert.deepEqual([...oobInstallSet].sort(), ['DataTable', 'ListDetailSplit']);
  // card from ListDetailSplit + button, table from DataTable
  assert.deepEqual([...shadcnInstallSet].sort(), ['button', 'card', 'table']);
});

test('resolvePicks closes transitively via relative sibling imports (./SiblingComposite)', (t) => {
  // Mirrors the real catalog: DetailView imports './Tabs', ListDetailSplit
  // imports './ItemList', CatalogView imports './ComparisonView' + './FeatureCard'.
  // The transitive closure must include those siblings even though they aren't
  // referenced via the `@/components/oob/` alias.
  const root = createTempCatalog(t, {
    primitives: [
      { name: 'button' },
      { name: 'card' },
      { name: 'tabs' },
    ],
    composites: [
      {
        name: 'Tabs',
        source: `import { Tabs } from '@/components/ui/tabs';\nexport default function Tabs(){return null}\n`,
      },
      {
        name: 'DetailView',
        source: `import { Card } from '@/components/ui/card';\nimport OOBTabs, { TabItem } from './Tabs';\nexport default function DetailView(){return null}\n`,
      },
    ],
  });
  const { oobInstallSet, shadcnInstallSet } = resolvePicks({
    picks: ['DetailView'],
    componentsRoot: root,
  });
  assert.deepEqual([...oobInstallSet].sort(), ['DetailView', 'Tabs']);
  assert.deepEqual([...shadcnInstallSet].sort(), ['card', 'tabs']);
});

test('parseCatalogImports captures both alias and relative-sibling OOB imports', () => {
  const src =
    `import { Card } from '@/components/ui/card';\n` +
    `import OOBTabs from './Tabs';\n` +
    `import FeatureCard from '../FeatureCard';\n` +
    `import DataTable from '@/components/oob/DataTable';\n`;
  const { ui, oob } = parseCatalogImports(src);
  assert.deepEqual([...ui].sort(), ['card']);
  assert.deepEqual([...oob].sort(), ['DataTable', 'FeatureCard', 'Tabs']);
});

test('resolvePicks expands shadcn-to-shadcn imports (form -> label, button)', (t) => {
  const root = seed(t);
  // synthesize a composite that imports only the `form` primitive
  const composite = path.join(root, 'react', 'oob_components', 'OnlyForm.tsx');
  fs.writeFileSync(composite, `import { cn } from '@/lib/utils';\nimport { Form } from '@/components/ui/form';\nexport default function OnlyForm(){return null}\n`);
  const { shadcnInstallSet } = resolvePicks({ picks: ['OnlyForm'], componentsRoot: root });
  assert.deepEqual([...shadcnInstallSet].sort(), ['button', 'form', 'label']);
});

test('installOobComposites installs SideNav sidebar and use-mobile hook transitively', (t) => {
  const root = createTempCatalog(t, {
    primitives: [{
      name: 'sidebar',
      source: "import { useIsMobile } from '@/hooks/use-mobile';\nexport const Sidebar = () => null;\n",
    }],
    composites: [{
      name: 'SideNav',
      source: "import { Sidebar } from '@/components/ui/sidebar';\nexport default function SideNav(){return null}\n",
    }],
  });
  const proj = createTempProject(t);
  const result = installOobComposites({
    projectRoot: proj,
    componentsRoot: root,
    picks: ['SideNav'],
  });

  assert.deepEqual(result.shadcnInstalled, ['sidebar']);
  assert.deepEqual(result.hooksInstalled, ['use-mobile']);
  assert.ok(fs.existsSync(path.join(proj, 'src', 'components', 'ui', 'sidebar.tsx')));
  assert.ok(fs.existsSync(path.join(proj, 'src', 'hooks', 'use-mobile.tsx')));
});

test('installOobComposites resolves hook-to-primitive dependencies', (t) => {
  const root = createTempCatalog(t, {
    primitives: [
      { name: 'toast' },
      {
        name: 'toaster',
        source: "import { useToast } from '@/hooks/use-toast';\nexport const Toaster = () => null;\n",
      },
    ],
    composites: [{
      name: 'Notifications',
      source: "import { Toaster } from '@/components/ui/toaster';\nexport default function Notifications(){return null}\n",
    }],
  });
  fs.writeFileSync(
    path.join(root, 'react', '_runtime', 'hooks', 'use-toast.ts'),
    "import type { ToastProps } from '@/components/ui/toast';\nexport function useToast(): ToastProps | null { return null; }\n"
  );
  const proj = createTempProject(t);
  const result = installOobComposites({
    projectRoot: proj,
    componentsRoot: root,
    picks: ['Notifications'],
  });

  assert.deepEqual(result.shadcnInstalled.sort(), ['toast', 'toaster']);
  assert.deepEqual(result.hooksInstalled, ['use-toast']);
  assert.ok(fs.existsSync(path.join(proj, 'src', 'components', 'ui', 'toast.tsx')));
  assert.ok(fs.existsSync(path.join(proj, 'src', 'hooks', 'use-toast.ts')));
});

test('resolvePicks throws on unknown pick with the valid set in the message', (t) => {
  const root = seed(t);
  assert.throws(
    () => resolvePicks({ picks: ['Nope'], componentsRoot: root }),
    /unknown OOB composite 'Nope'.*Valid:.*Form/
  );
});

test('resolvePicks throws when a composite imports a non-existent shadcn primitive', (t) => {
  const root = createTempCatalog(t, {
    primitives: [{ name: 'button' }],
    composites: [{
      name: 'Bad',
      source: "import { cn } from '@/lib/utils';\nimport { Missing } from '@/components/ui/missing';\nexport default function Bad(){return null}\n",
    }],
  });
  assert.throws(
    () => resolvePicks({ picks: ['Bad'], componentsRoot: root }),
    /imports '@\/components\/ui\/missing'/
  );
});

test('installOobComposites copies primitives and composites flat into the project', (t) => {
  const cat = seed(t);
  const proj = createTempProject(t);
  const result = installOobComposites({
    projectRoot: proj,
    componentsRoot: cat,
    picks: ['Form', 'DataTable'],
  });
  assert.deepEqual(result.requestedPicks, ['Form', 'DataTable']);
  // shadcn primitives end up flat under src/components/ui/
  for (const p of ['button', 'input', 'label', 'table']) {
    assert.ok(fs.existsSync(path.join(proj, 'src', 'components', 'ui', `${p}.tsx`)), `missing ${p}.tsx`);
  }
  // OOB composites flat under src/components/oob/
  for (const c of ['Form', 'DataTable']) {
    assert.ok(fs.existsSync(path.join(proj, 'src', 'components', 'oob', `${c}.tsx`)), `missing ${c}.tsx`);
  }
  assert.deepEqual(result.oobInstalled.sort(), ['DataTable', 'Form']);
  assert.deepEqual(result.shadcnInstalled.sort(), ['button', 'input', 'label', 'table']);
});

test('installOobComposites is idempotent', (t) => {
  const cat = seed(t);
  const proj = createTempProject(t);
  installOobComposites({ projectRoot: proj, componentsRoot: cat, picks: ['Form'] });
  const second = installOobComposites({ projectRoot: proj, componentsRoot: cat, picks: ['Form'] });
  assert.equal(second.shadcnInstalled.length, 0);
  assert.equal(second.oobInstalled.length, 0);
  assert.ok(second.skipped.length > 0);
});

test('installOobComposites validates projectRoot and picks', (t) => {
  assert.throws(() => installOobComposites({ projectRoot: '/no/such', picks: ['Form'] }), /projectRoot not found/);
  const cat = seed(t);
  const proj = createTempProject(t);
  assert.throws(() => installOobComposites({ projectRoot: proj, componentsRoot: cat, picks: 'Form' }), /picks must be an array/);
});
