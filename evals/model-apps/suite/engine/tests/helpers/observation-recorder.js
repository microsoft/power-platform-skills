'use strict';
// Recording accessors for the raw request's observation tests: what a port reads of an answer, of the headers it carries, of a
// scripted rule and of a clock, in order. Each `watch(label, plan)` is a Proxy whose every property read, `in`, own-key listing and
// property description is written to `trace` as it happens; a port that reads a field twice, or enumerates what it need not, shows
// it there. The plan names, per field, the value of each successive read - the last one repeats - so a second read can see another
// value than the first, or a throw:
//   { error: ['', '$undefined'] }                  '' on the first read, undefined after
//   { statusCode: [401] }                          401 on every read
//   { body: [{ $throw: 'read twice' }] }           every read throws
//   { headers: [{ $watch: 'headers0', plan }] }    a watched object of its own, the same one on every read
//   { now: [{ $returns: 1000 }] }                  a function answering 1000 (or throwing, for { $returns: { $throw } })
//   { when: [{ $date: 0 }] }                       a Date of that instant (the realm's own), the same one on every read
// `strict`: a read of a field the plan does not name throws (an unscheduled read); otherwise it answers undefined, as an answer
// that lacks the field does. The plan is plain JSON, so it crosses into a bare V8 realm as text.
//
// One function with no outer reference, so its source is evaluated in that realm too (environment-port-conformance.test.js).
function observationRecorder(strict) {
  const trace = [];
  function materialize(spec, label) {
    if (spec === '$undefined') return () => undefined;
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) return () => spec;
    if ('$throw' in spec) return () => { throw new Error(`${label}: ${spec.$throw}`); };
    if ('$date' in spec) {
      const made = new Date(spec.$date);
      return () => made;
    }
    if ('$watch' in spec) {
      const made = watch(spec.$watch, spec.plan);
      return () => made;
    }
    if ('$returns' in spec) {
      const inner = materialize(spec.$returns, `${label}()`);
      const fn = () => inner();
      return () => fn;
    }
    return () => spec;
  }
  function watch(label, plan) {
    const specs = {};
    const reads = {};
    const listed = [];
    for (const key of Object.keys(plan)) {
      specs[key] = plan[key].map((spec) => materialize(spec, `${label}.${key}`));
      if (plan[key][0] !== '$undefined') listed.push(key);
    }
    return new Proxy({}, {
      get(_target, key) {
        // A promise's resolution asks every object it is handed for `then`; that is the promise machinery, not the port.
        if (typeof key === 'symbol' || key === 'then') return undefined;
        trace.push(`${label}.${key}`);
        if (!Object.prototype.hasOwnProperty.call(specs, key)) {
          if (strict) throw new Error(`unscheduled read of ${label}.${key}`);
          return undefined;
        }
        reads[key] = (reads[key] || 0) + 1;
        return specs[key][Math.min(reads[key], specs[key].length) - 1]();
      },
      has(_target, key) {
        trace.push(`${label} has ${String(key)}`);
        return listed.includes(key);
      },
      ownKeys() {
        trace.push(`${label} keys`);
        return listed.slice();
      },
      getOwnPropertyDescriptor(_target, key) {
        if (typeof key === 'symbol') return undefined;
        trace.push(`${label} describe ${key}`);
        return listed.includes(key) ? { value: undefined, writable: true, enumerable: true, configurable: true } : undefined;
      },
    });
  }
  return { trace, watch };
}

// Each case run on the in-memory port `makeEnvironment` over watched rules (and a watched clock when the case has one), in order:
// answers, per case, the trace, what the request ended with, how many requests left and the waits. Evaluated in Node, or in the
// realm with the recorder and the port evaluated there too; only text crosses.
//   case: { strict?, rules: [plan, ...], clock?: plan, token?, request: { method, path, includeHeaders? }, options?: { once? } }
function memoryObservation(makeEnvironment, recorderOf, casesText) {
  const cases = JSON.parse(casesText);
  const out = [];
  return cases.reduce((chain, c) => chain.then(() => {
    const rec = recorderOf(c.strict === true);
    const options = { origin: 'https://contoso.crm.dynamics.com', answers: c.rules.map((plan, i) => rec.watch(`rule${i}`, plan)), token: c.token || 'tok' };
    if (c.clock) options.clock = rec.watch('clock', c.clock);
    const environment = makeEnvironment(options);
    return environment.request(c.request, c.options || {}).then(
      (answer) => ({ trace: rec.trace.slice(), ended: { status: answer.status, data: answer.data, headers: answer.headers === undefined ? 'none' : 'object' } }),
      (error) => ({ trace: rec.trace.slice(), ended: { error: String(error.message) } }),
    ).then((run) => { out.push({ trace: run.trace, ended: run.ended, sent: environment.wire().length, waits: environment.waits() }); });
  }), Promise.resolve()).then(() => JSON.stringify(out));
}

module.exports = { observationRecorder, memoryObservation };
