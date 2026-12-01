'use strict';

// The production makers of the build root's lease families (scripts/host/build-root-leases.js says when each is asked and what its
// input holds). Each is called unbound, once per lease, with a frozen input of its own, and answers its family's port; the root
// checks the port against the family's column and seals the six as one bag.
//
// The publication and plain families' ports are built by the root itself, over the lease only, and handed to the maker in its input:
// the maker answers that port as it is (the root refuses any other value). The theme maker's port opens one of the root's theme runs
// by base name, through the lease-checked `openNamed` the root handed it; it never names an SDK. The workflow maker's port opens
// effects and binds the latched store through the two functions the root handed it, and nothing else.

const publication = (input) => input.producer;
const plain = (input) => input.facet;
function theme(input) {
  const { openNamed } = input;
  return Object.freeze({ open: (name) => openNamed(name) });
}
// The workflow port opens each effect through the root's `runEffect`, beneath the lease, never the process-wide effect context, and
// binds only the store the build's owner latched: a store handed to `bindStore` (the one the build body opened itself, say) is
// refused rather than ignored, so no caller can believe it bound a store it chose.
function workflow(input) {
  const { runEffect, bindLatchedWorkflow } = input;
  return Object.freeze({
    effect: (record, work) => runEffect(record, work),
    bindStore(...given) {
      if (given.length !== 0) throw new TypeError('workflow.bindStore takes no store: it binds the store the build\'s owner latched');
      return bindLatchedWorkflow();
    },
  });
}

// The configuration port is the root's configuration input under the column's names (its `runC` is the port's `run`), each member
// handed on as the root made it. Only those five own data members are read (an accessor is refused, never run), so nothing else an
// input might carry (a context, the protected selector, a store) reaches the port. The lease's protected view is no member: the body
// takes it from the root's carrier, which answers null on a plain lease, where the root's selection itself refuses.
const CONFIGURATION_MEMBERS = Object.freeze([['run', 'runC'], ['claimValue', 'claimValue'], ['valueWrite', 'valueWrite'], ['creates', 'creates'], ['edits', 'edits']]);
function configuration(input) {
  const own = (from) => { const d = Object.getOwnPropertyDescriptor(input, from); if (d === undefined || !('value' in d)) throw new TypeError(`the configuration input gives no data member '${from}'`); return d.value; };
  return Object.freeze(Object.fromEntries(CONFIGURATION_MEMBERS.map(([name, from]) => [name, own(from)])));
}

// The managed port projects the two functions the root handed it, as they are: the lease's never-admitted checked set (`runSet`,
// build-create-drivers.js: only the lease's selected configuration port opens an ordinary set) and its view and
// chart creation port (`runCreate`, build-create-port.js), which pins each create's draft and pushes it through the create's own
// child. Nothing else reaches the maker: no dry create, SDK or opener, so no create can be worked out or sent beside the port's.
function managed(input) {
  const { runSet, runCreate } = input;
  return Object.freeze({ set: runSet, creates: Object.freeze({ run: runCreate }) });
}

module.exports = { makers: Object.freeze({ configuration, workflow, publication, theme, plain, managed }) };
