'use strict';
// The rule plan of the strict page judge. Every protection the judge applies is one rule here, with the label its rejection carries and the
// phase it runs in. A judge asks `plan.on(id)` BEFORE it evaluates the rule's predicate: an omitted rule answers false and its predicate is
// never run, so a switch-off removes the protection itself - it does not compute a rejection and then discard it. `plan.counts` says how
// often each rule was evaluated, so a switch-off can prove the omitted rule ran zero times.
//
// A rejection is { check: <label>, rule: <id>, event: <the event it points to>, side, phase, why }. The controls assert all of label, rule,
// event, side and phase, so a protection that is switched off cannot be stood in for by another one with the same label without the
// control noticing (the switch map records which other rule, if any, still rejects the fault).
const PHASES = ['complete', 'authorize', 'record', 'same', 'floor', 'compare', 'effects', 'manifest', 'wording'];

const R = (label, phase) => [label, phase];
const RULES = {
  // environment
  'env.copy-origin': R('environment event', 'authorize'),
  'env.copy-complete': R('environment event', 'authorize'),
  'env.copy-cursor': R('environment event', 'authorize'),
  'env.copy-interval': R('environment event', 'authorize'),
  'env.copy-version': R('environment event', 'authorize'),
  'env.ordinary': R('environment event', 'authorize'),
  'env.helper-copy': R('environment event', 'authorize'),
  // descriptors
  'fd.generation': R('handle lifetime', 'authorize'),
  'fd.identity': R('handle lifetime', 'authorize'),
  'fd.verify-before-write': R('handle lifetime', 'authorize'),
  'fd.verified': R('handle lifetime', 'authorize'),
  'fd.slices': R('handle lifetime', 'authorize'),
  'fd.total': R('handle lifetime', 'authorize'),
  'fd.size': R('handle lifetime', 'authorize'),
  'fd.flush-before-close': R('handle lifetime', 'authorize'),
  'fd.live': R('handle lifetime', 'authorize'),
  'fd.drain': R('handle lifetime', 'authorize'),
  'fd.unlink-name': R('handle lifetime', 'authorize'),
  'fd.unlink-recheck': R('handle lifetime', 'authorize'),
  'fd.unlink-bytes': R('handle lifetime', 'authorize'),
  'fd.unlink-final-name': R('handle lifetime', 'authorize'),
  'fd.unlink-shortcut': R('handle lifetime', 'authorize'),
  'fd.posix-flags': R('handle lifetime', 'authorize'),
  'fd.posix-dir': R('handle lifetime', 'authorize'),
  // origin and operation policy
  'op.target': R('target', 'authorize'),
  'op.executable': R('executable', 'authorize'),
  'op.forbidden': R('forbidden effect', 'authorize'),
  'op.path': R('exact path', 'authorize'),
  'op.origin': R('resolved origin', 'authorize'),
  'op.route': R('route forbidden', 'authorize'),
  'acl.target': R('ACL', 'authorize'),
  'acl.sid': R('ACL', 'authorize'),
  'acl.posix-mode': R('ACL', 'authorize'),
  'acl.posix-readback': R('ACL', 'authorize'),
  // the named Windows fallback's helper protocol (helpers/strict-page-helper.js)
  'acl.helper-id': R('ACL', 'authorize'),
  'acl.helper-encoding': R('ACL', 'authorize'),
  'acl.helper-verb': R('ACL', 'authorize'),
  'acl.helper-target': R('ACL', 'authorize'),
  'acl.helper-list': R('ACL', 'authorize'),
  'acl.helper-retry': R('ACL', 'authorize'),
  'launch.tool-options': R('launch input exact', 'authorize'),
  'launch.fast-only': R('executable', 'authorize'),
  'launch.posix-none': R('executable', 'authorize'),
  'launch.helper-file': R('executable', 'authorize'),
  'launch.helper-script': R('launch input exact', 'authorize'),
  'launch.helper-options': R('launch input exact', 'authorize'),
  'launch.helper-port': R('launch input exact', 'authorize'),
  'launch.helper-startup': R('launch reconciled', 'authorize'),
  'launch.helper-timeout': R('launch reconciled', 'authorize'),
  'launch.helper-ack': R('launch reconciled', 'authorize'),
  'launch.helper-drain': R('launch reconciled', 'authorize'),
  // the record's view of the backend
  'fwd.lookup': R('port lookup', 'authorize'),
  'fwd.call': R('receiver', 'authorize'),
  'fwd.answer': R('argument shape', 'authorize'),
  'fwd.order': R('argument shape', 'authorize'),
  'fwd.flags': R('argument shape', 'authorize'),
  'fwd.identity': R('fixed identity', 'authorize'),
  'fwd.alias': R('alias', 'authorize'),
  'fwd.callback': R('callback', 'authorize'),
  // completeness of one run
  'run.service': R('service present', 'complete'),
  'run.mirror': R('trace complete', 'complete'),
  'run.worker-install': R('trace complete', 'complete'),
  'run.capture': R('trace complete', 'complete'),
  'run.proof': R('trace complete', 'complete'),
  'launch.injected': R('launch reconciled', 'complete'),
  'launch.outcome': R('launch reconciled', 'complete'),
  'launch.thread': R('launch reconciled', 'complete'),
  'launch.reverse': R('launch reconciled', 'complete'),
  'launch.terminal': R('launch reconciled', 'complete'),
  'launch.outlived': R('launch reconciled', 'complete'),
  'stage.located': R('reached boundary witnessed', 'complete'),
  'stage.dispatcher': R('reached boundary witnessed', 'complete'),
  'stage.entry': R('reached boundary witnessed', 'complete'),
  'stage.ports-hit': R('reached boundary witnessed', 'complete'),
  'stage.ports-members': R('reached boundary witnessed', 'complete'),
  'stage.sdk': R('reached boundary witnessed', 'complete'),
  'stage.backend-port': R('reached boundary witnessed', 'complete'),
  'stage.files-port': R('reached boundary witnessed', 'complete'),
  'stage.marker': R('reached boundary witnessed', 'complete'),
  'stage.getter': R('reached boundary witnessed', 'complete'),
  'stage.member': R('reached boundary witnessed', 'complete'),
  'stage.return': R('reached boundary witnessed', 'complete'),
  'prefix.counts': R('dispatch prefix', 'complete'),
  'prefix.bytes': R('dispatch prefix', 'complete'),
  'prefix.join': R('dispatch prefix', 'complete'),
  'term.cut': R('terminal match', 'complete'),
  'term.outer': R('terminal match', 'complete'),
  'term.inner': R('terminal match', 'complete'),
  'term.effect': R('terminal match', 'complete'),
  'term.unsent': R('terminal match', 'complete'),
  'term.exit': R('terminal match', 'complete'),
  // the record's contents
  'rec.presence': R('record contents', 'record'),
  'rec.mime-id': R('record contents', 'record'),
  'rec.cardinality': R('record contents', 'record'),
  'rec.first-batch': R('record contents', 'record'),
  'rec.retained': R('record contents', 'record'),
  'rec.none': R('record contents', 'record'),
  // the two candidate runs, and the legacy floor
  'same.raw': R('same run', 'same'),
  'floor.differences': R('differences-floor', 'floor'),
  // ordered comparison, one comparator per field
  'cmp.lookup': R('port lookup', 'compare'),
  'cmp.shape': R('argument shape', 'compare'),
  'cmp.receiver': R('receiver', 'compare'),
  'cmp.alias': R('alias', 'compare'),
  'cmp.callback': R('callback', 'compare'),
  'cmp.load': R('first product load', 'compare'),
  'cmp.env': R('environment event', 'compare'),
  'cmp.launch': R('launch input exact', 'compare'),
  'cmp.identity': R('fixed identity', 'compare'),
  'cmp.dispatch': R('dispatch bytes', 'compare'),
  'cmp.draw': R('draw ordinal', 'compare'),
  'cmp.timer': R('wait before resend', 'compare'),
  'cmp.terminal': R('terminal match', 'compare'),
  'cmp.file': R('file event', 'compare'),
  'cmp.stage': R('reached boundary witnessed', 'compare'),
  'cmp.other': R('observation', 'compare'),
  'cmp.threads': R('launch reconciled', 'compare'),
  'cmp.stream': R('stream byte', 'compare'),
  'cmp.exit': R('terminal match', 'compare'),
  'cmp.service': R('dispatch bytes', 'compare'),
  'cmp.snapshot': R('snapshot', 'compare'),
  'cmp.effects': R('dispatch bytes', 'effects'),
  // the matrix's receipts
  'man.selection': R('manifest exact', 'manifest'),
  'man.sides': R('manifest exact', 'manifest'),
  'man.schema': R('manifest exact', 'manifest'),
  'man.binding': R('manifest exact', 'manifest'),
  'man.verdict': R('manifest exact', 'manifest'),
  'man.artifacts': R('manifest exact', 'manifest'),
  'man.digest': R('manifest exact', 'manifest'),
  'man.replay': R('manifest exact', 'manifest'),
  // review-only text checks
  'word.phrase': R('public wording', 'wording'),
  'word.pointer': R('public wording', 'wording'),
};

/**
 * A plan with the rules `omit` left out. An id that is not a rule throws: a misspelt switch-off must not pass for a working one.
 * `plan.on(id)` answers whether the rule runs, and counts each evaluation; `plan.reject(id, {...})` makes its rejection.
 */
function plan(omit = []) {
  const off = new Set(omit);
  for (const id of off) if (!RULES[id]) throw new Error(`no rule ${id}`);
  const counts = Object.create(null);
  return {
    omitted: [...off].sort(),
    counts,
    on(id) {
      if (!RULES[id]) throw new Error(`no rule ${id}`);
      if (off.has(id)) return false;
      counts[id] = (counts[id] || 0) + 1;
      return true;
    },
    reject(id, { event = null, side = null, why = '', ...extra } = {}) {
      const [check, phase] = RULES[id];
      return { check, rule: id, event: event === null ? null : String(event).slice(0, 900), side, phase, why, ...extra };
    },
  };
}

const planFromEnv = (env = process.env) => plan(String(env.STRICT_PAGE_OMIT || '').split(',').filter(Boolean));

module.exports = { RULES, PHASES, plan, planFromEnv };
