'use strict';
// The Node binding of create-request-body: its logic is engine/managed/create-request-body.js, which reads URLs through a `url` port
// and reaches the throwaway opener through a `throwawaySdk` port; this file hands it Node's WHATWG URL (scripts/host/node/ports.js
// `url`: the parse `new URL` gave it before the split) and this folder's throwaway-sdk.js, required only when today's route first
// asks for it, as before. What the module does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createRequestBodies } = require('../../engine/managed/create-request-body.js');

const { expectedCreateBody, captureCreateBody } = createRequestBodies({ url: nodePorts().url, throwawaySdk: () => require('./throwaway-sdk.js') });

// A plain object of names, as before: callers and tests replace `expectedCreateBody` on it before the modules that take it load.
module.exports = { expectedCreateBody, captureCreateBody };