# Angular OOB Component Catalog

The **Angular tier** of the Power Pages OOB component catalog — the counterpart
to `../react/`. It is built on **spartan/ui (spartan-ng)**, the shadcn/ui
equivalent for Angular.

| Tier | Folder | Authored by |
|---|---|---|
| **spartan/ui (helm)** | `spartan_components/` | spartan-ng (`@spartan-ng/cli`, copied source) — the shadcn-equivalent primitives |
| **OOB** | `oob_components/` | This repo — higher-level composites built on the primitives |

## Why spartan/ui

shadcn/ui is React-only. spartan/ui is its direct Angular analogue and maps 1:1
to what the React tier already does:

| Concern | React tier | Angular tier (this) |
|---|---|---|
| Headless primitives | Radix UI | `@spartan-ng/brain` (Angular CDK) |
| Styled copy-paste layer | shadcn `ui/<kebab>.tsx` | spartan **helm** `hlm-*` (in `spartan_components/`) |
| Styling | Tailwind v3 + HSL vars | **Tailwind v4** + **oklch** vars |
| Class merge util | `cn()` | `hlm()` / `classes()` (`spartan_components/utils`) |

> The Angular tier intentionally tracks the *current* spartan 1.0 stack
> (Tailwind v4, oklch theme, `data-slot` styling). It is therefore not byte-equal
> to the React tier's Tailwind v3 / HSL setup — same design system, newer engine.

## Layout

```
angular/
├── README.md                 (this file)
├── OOB_INDEX.md              index of the 29 composites
├── _runtime/                 copied/declared into every consuming site
│   ├── styles.css            Tailwind v4 imports + @spartan-ng/brain preset + slate oklch theme + decorative utilities
│   ├── postcssrc.json        the .postcssrc.json contents (@tailwindcss/postcss)
│   ├── tsconfig.paths.json   @spartan-ng/helm/* path aliases
│   └── lib/oob.ts            shared composite types + hlm re-export (`@/lib/oob`)
├── spartan_components/        33 helm primitives (button, card, input, table, tabs, calendar, carousel, sidebar, command, dialog, …)
│   └── <primitive>/src/...
└── oob_components/            29 composites (Header, Footer, FeatureCard, Charts, Carousel, Calendar, SideNav, …)
    └── <Pascal>.ts
```

## How it was generated

The `spartan_components/` primitives were generated into a scratch Angular app
with the spartan CLI (`ng g @spartan-ng/cli:ui <primitive>`) using the `nova`
style + `slate` theme, then copied here verbatim. To refresh or add a primitive,
regenerate it the same way and copy the resulting `libs/ui/<primitive>` tree in.

## Theme token contract

The theme uses the modern shadcn **oklch** convention (see `_runtime/styles.css`):
`--background`, `--foreground`, `--primary`, `--muted`, `--border`, `--ring`,
`--radius`, plus `--sidebar-*`. The `@spartan-ng/brain/hlm-tailwind-preset.css`
maps these to Tailwind theme colors (`bg-primary`, `text-muted-foreground`, …).
Re-theme a site by overriding the `:root` / `:root.dark` blocks — every composite
reflows automatically.

## Previewing / testing

Use the **Angular OOB playground** at `../playground-angular/` — a local app that
live-renders every composite with interactive controls, presets and copy-pasteable
wrapper code. See its README to run it.

## Consuming in a real site

See the "Consuming the catalog" section of `OOB_INDEX.md`.
