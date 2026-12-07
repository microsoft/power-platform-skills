'use strict';

// Time and cost of one design evaluation run, attached to grade.json as `runInfo` and shown at the end of the report.
// Time is measured by the scripts. Tokens and credits come only from the host that ran the judge; nothing is estimated.

const USAGE_FIELDS = {
  model: (v) => typeof v === 'string' && v.length > 0 && v.length <= 80,
  inputTokens: (v) => Number.isSafeInteger(v) && v >= 0,
  outputTokens: (v) => Number.isSafeInteger(v) && v >= 0,
  totalTokens: (v) => Number.isSafeInteger(v) && v >= 0,
  calls: (v) => Number.isSafeInteger(v) && v >= 0,
  durationMs: (v) => Number.isSafeInteger(v) && v >= 0,
  credits: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  creditUnit: (v) => typeof v === 'string' && v.length > 0 && v.length <= 40,
};

// Returns { usage } (normalized) or { error }.
function validateUsage(usage) {
  if (usage == null) return { usage: null };
  if (typeof usage !== 'object' || Array.isArray(usage)) return { error: 'usage must be an object.' };
  for (const [k, v] of Object.entries(usage)) {
    if (!USAGE_FIELDS[k]) return { error: `usage: unknown field "${k}" (allowed: ${Object.keys(USAGE_FIELDS).join(', ')}).` };
    if (!USAGE_FIELDS[k](v)) return { error: `usage.${k} has an invalid value.` };
  }
  if (usage.credits != null && !usage.creditUnit) return { error: 'usage.credits needs a creditUnit (for example "premium requests").' };
  const out = { ...usage };
  if (out.totalTokens == null && out.inputTokens != null && out.outputTokens != null) out.totalTokens = out.inputTokens + out.outputTokens;
  return { usage: Object.keys(out).length ? out : null };
}

const ms = (a, b) => {
  const d = Date.parse(b) - Date.parse(a);
  return Number.isFinite(d) && d >= 0 ? d : null;
};

// timing: { collect: {startedAt, finishedAt}, judge: {startedAt?, finishedAt?, durationMs?, source}, grade: {startedAt, finishedAt} }
function buildRunInfo({ collect, judge, grade, usage } = {}) {
  const phase = (p, extra = {}) => (p ? { ...p, durationMs: p.durationMs != null ? p.durationMs : ms(p.startedAt, p.finishedAt), ...extra } : null);
  const timing = { collect: phase(collect), judge: phase(judge), grade: phase(grade) };
  const start = collect && collect.startedAt;
  const end = grade && grade.finishedAt;
  timing.total = { startedAt: start || null, finishedAt: end || null, durationMs: start && end ? ms(start, end) : null };
  return { timing, usage: { judge: usage || null } };
}

// The review's own working time: collection and grading as the scripts measured them, plus the judge's time when the
// host reported it or it was measured around the judge call. Returns null when the judge's time is known only from file
// times, which can include waiting (for the agent to start, or for the user), so no misleading figure is shown.
function activeDurationMs(info) {
  const t = (info && info.timing) || {};
  const judgeOk = t.judge && (t.judge.source === 'host' || t.judge.source === 'measured') && t.judge.durationMs != null;
  if (!judgeOk || !t.collect || t.collect.durationMs == null || !t.grade || t.grade.durationMs == null) return null;
  return t.collect.durationMs + t.judge.durationMs + t.grade.durationMs;
}

function formatDuration(msValue) {
  if (msValue == null) return '—';
  const s = Math.round(msValue / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function formatTokens(n) {
  if (n == null) return '—';
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

module.exports = { validateUsage, buildRunInfo, activeDurationMs, formatDuration, formatTokens, USAGE_FIELDS };
