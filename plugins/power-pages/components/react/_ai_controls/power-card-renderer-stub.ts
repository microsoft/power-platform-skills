// No-op stub for @maker-studio/power-card-renderer (a private Azure-feed package).
// SummaryControl statically imports AdaptiveCard but only renders it behind a
// backend-data gate, so for a no-backend PoC these no-ops let the bundle resolve
// and the control render. Copied to <site>/src/stubs/power-card-renderer.ts and
// aliased in vite.config.ts by install-ai-controls.js.
export function AdaptiveCard(): null {
  return null;
}

export function initializeAdaptiveCardElements(_useAdvanced?: boolean): void {
  /* no-op */
}

export default { AdaptiveCard, initializeAdaptiveCardElements };
