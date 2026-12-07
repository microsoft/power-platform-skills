'use strict';
// The two retry policies a build-level failure can carry: NEVER (a run again cannot change it) and SERVICE (the service may answer
// otherwise next time). Defined here, pure, so an engine feature can raise a failure that carries one without loading the build's
// Node-side retry policy; host/retry-policy.js re-exports this same frozen object, so every comparison sees one value.
const RETRY = Object.freeze({ NEVER: 'never', SERVICE: 'service' });

module.exports = { RETRY };