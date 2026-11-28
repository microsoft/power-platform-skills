'use strict';
// Loaded with `node --require` into every process of a wide run (op-closure-wide.js): installs the operations' recorder before any
// script loads, and OP_CLOSURE_OUT makes each process that ran an operation write what it saw as it exits.
require('./op-closure.js').installOps();
