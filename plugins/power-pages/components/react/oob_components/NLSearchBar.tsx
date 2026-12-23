import * as React from 'react';
// Compiled search-bar control, vendored to src/vendor/sophia by
// scripts/components/install-ai-controls.js (with a co-located .d.ts shim), so
// this import resolves only after that step runs.
import { NLSearchBarWrapped } from '@/vendor/sophia/NLSearchBar';
import { AiControlTheme, resolveAiTheme, nlSearchBarCss } from '@/vendor/ai-theme';

// The control's i18n layer reads window._nativeControlConfig.publicPath.
if (typeof window !== 'undefined' && !(window as any)._nativeControlConfig) {
  (window as any)._nativeControlConfig = { publicPath: '' };
}

const Control = NLSearchBarWrapped;

export interface NLSearchBarProps {
  placeHolder?: string;
  listId?: string;
  /** Power Pages AI suggestions endpoint. Optional — calls fail gracefully without a backend. */
  aiSuggestionsUrl?: string;
  /** Power Pages NL → filter-tags endpoint. Optional — calls fail gracefully without a backend. */
  filtersUrl?: string;
  base64SecureConfig?: string;
  /** Optional theme overrides; defaults to the site's shadcn tokens so the bar matches the page. */
  theme?: AiControlTheme;
}

/**
 * Natural-language search bar. Renders a search input with async suggestions and
 * filter-tag chips. Without a configured backend it still renders and is typeable;
 * suggestion/filter calls simply return nothing.
 */
export default function NLSearchBar(props: NLSearchBarProps) {
  const [query, setQuery] = React.useState<Record<string, unknown>>({
    searchPhrase: '',
    nlSearchFilter: '',
  });
  const scope = 'ai-nlsearch-' + React.useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <div className={scope}>
      <style>{nlSearchBarCss(scope, resolveAiTheme(props.theme))}</style>
      <Control
        placeHolder={props.placeHolder ?? 'Describe what you want to find…'}
        listId={props.listId ?? 'list'}
        aiSuggestionsUrl={props.aiSuggestionsUrl}
        filtersUrl={props.filtersUrl}
        base64SecureConfig={props.base64SecureConfig ?? ''}
        query={query}
        setQuery={setQuery}
      />
    </div>
  );
}
