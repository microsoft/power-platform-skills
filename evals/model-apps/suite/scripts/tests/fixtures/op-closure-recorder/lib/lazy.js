'use strict';
// Required lazily by a maker (makers.js lazyPort), first while an operation runs.
function lazyWork() { return 'lazy'; }

module.exports = { lazyWork };
