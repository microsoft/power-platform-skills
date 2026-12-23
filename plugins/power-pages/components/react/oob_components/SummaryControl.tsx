import * as React from 'react';
// Compiled summary / insights control, vendored to src/vendor/sophia by
// scripts/components/install-ai-controls.js (with a co-located .d.ts shim), so
// this import resolves only after that step runs.
import { SummaryControl as SummaryControlImpl } from '@/vendor/sophia/SummaryControl';
import {
  AiControlTheme,
  resolveAiTheme,
  summaryControlCss,
  summaryInsightsStyle,
} from '@/vendor/ai-theme';

if (typeof window !== 'undefined' && !(window as any)._nativeControlConfig) {
  (window as any)._nativeControlConfig = { publicPath: '' };
}

const Control = SummaryControlImpl;

export interface SummaryControlProps {
  id?: string;
  /** Power Pages AI summary endpoint. Optional — without a backend the card renders an empty frame. */
  aiInsightsUrl?: string;
  aiSummaryTitle?: string;
  base64config?: string;
  /** Optional theme overrides; defaults to the site's shadcn tokens so the card matches the page. */
  theme?: AiControlTheme;
  /** Advanced: override the themed insights-container style (merged over the theme). */
  aiInsightsStyle?: { margin?: string | number; border?: string; background?: string };
  aiSummaryContentStyle?: { fontSize?: string | number; color?: string };
  aiSummaryHeadingStyle?: { fontSize?: string | number; color?: string };
}

/**
 * Insights / dashboard panel: pairs bar / line / pie charts with an AI-style
 * summary write-up. Renders the card chrome (title, copy, collapse) and — when a
 * backend is wired — a markdown summary + charts. Without a backend it renders an
 * empty / "unable to load" frame (streaming disabled).
 */
export default function SummaryControl(props: SummaryControlProps) {
  const t = resolveAiTheme(props.theme);
  const scope = 'ai-summary-' + React.useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <div className={scope}>
      <style>{summaryControlCss(scope, t)}</style>
      <Control
        id={props.id ?? 'list'}
        modernList="true"
        aiInsightsEnabled={true}
        aiInsightsUrl={props.aiInsightsUrl ?? '/_services/entity-grid-ai-summary.json'}
        base64config={props.base64config ?? ''}
        aiInsightsPosition="top"
        aiSummaryTitle={props.aiSummaryTitle ?? 'AI Summary'}
        enableStreaming={false}
        aiInsightsStyle={{ ...summaryInsightsStyle(t), ...(props.aiInsightsStyle ?? {}) }}
        aiSummaryContentStyle={{ color: t.text, ...(props.aiSummaryContentStyle ?? {}) }}
        aiSummaryHeadingStyle={{ color: t.text, ...(props.aiSummaryHeadingStyle ?? {}) }}
      />
    </div>
  );
}
