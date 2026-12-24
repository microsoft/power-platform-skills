# Power Pages OOB Composite Index (test fixture)

## Composite API reference

### DataTable

Default export: `import DataTable from "@/components/oob/DataTable";`

```ts
interface DataTableProps { columns: string[]; rows: unknown[]; }
```

```tsx
<DataTable columns={[]} rows={[]} />
```

**A11y:** Uses a native table with column headers.

---

### DetailView

Default export: `import DetailView from "@/components/oob/DetailView";`

```ts
interface DetailViewProps { title: string; }
```

```tsx
<DetailView title="Case" />
```

**A11y:** Headings follow document order.

---

### FeatureCard

Default export: `import FeatureCard from "@/components/oob/FeatureCard";`

```ts
interface FeatureCardProps { title: string; description?: string; }
```

```tsx
<FeatureCard title="Fast" />
```

**A11y:** Card title is a heading.

---

### Form

Default export: `import Form from "@/components/oob/Form";`

```ts
interface FormField {
  id: string;                       // REQUIRED, must be unique within the form
  type: "text" | "email" | "select" | "checkbox" | "textarea";
  label: string;                    // REQUIRED, rendered via <label htmlFor={id}>
  placeholder?: string;
  required?: boolean;
  description?: string;
  options?: { value: string; label: string }[];
}

interface FormProps {
  fields: FormField[];
  onSubmit: (data: Record<string, unknown>) => void | Promise<void>;
  submitLabel?: string;
}
```

```tsx
<Form fields={[{ id: "email", type: "email", label: "Email" }]} onSubmit={save} />
```

**A11y:** Every field has a programmatic label; errors are announced via aria-describedby.

> **Note:** Use one Form per logical submission.

---

### Header

Default export: `import Header from "@/components/oob/Header";`

```ts
interface HeaderProps { brand: string; links: { label: string; href: string }[]; }
```

```tsx
<Header brand="Contoso" links={[]} />
```

**A11y:** Renders a nav landmark.

---

### HeroSection

Default export: `import HeroSection from "@/components/oob/HeroSection";`

```ts
interface HeroSectionProps { title: string; variant?: "centered" | "split"; }
```

```tsx
<HeroSection title="Welcome" variant="split" />
```

**Variants:**
- `variant`: `centered` (default) | `split`

**A11y:** Title renders as the page h1.

---

### LoginForm

Default export: `import LoginForm from "@/components/oob/LoginForm";`

```ts
interface LoginFormProps { onSubmit: (u: string, p: string) => void; }
```

```tsx
<LoginForm onSubmit={login} />
```

**A11y:** Password field has autocomplete=current-password.

---

### NLSearchBar

Default export: `import NLSearchBar from "@/components/oob/NLSearchBar";`

```ts
interface NLSearchBarProps { placeholder?: string; }
```

```tsx
<NLSearchBar />
```

**A11y:** Search landmark with a labelled input.

---

### SideNav

Default export: `import SideNav from "@/components/oob/SideNav";`

```ts
interface SideNavProps { items: { label: string; href: string }[]; }
```

```tsx
<SideNav items={[]} />
```

**A11y:** Renders a nav landmark.

---
