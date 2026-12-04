'use strict';
// The one trusted judgement of a value-only completion's single POST (configuration-protected.js completeValueOnce), at the path
// the released plugin loaded it from. Its rules live in engine/features/configuration/configuration-value-entrance.js, made here
// once, when this module loads, over what the module has always used on Node, as this module loaded it:
//   bindings   configuration-create-bindings.js, the module itself (createSetClassifier is read off it at each call, as it was)
// The exports are written out by name, so the shape a caller of this path reads is the one it always was.
const B = require('../lib/configuration-create-bindings.js');
const { createConfigurationValueEntrance } = require('../../engine/features/configuration/configuration-value-entrance.js');

const { classifierFor, acceptValueResult } = createConfigurationValueEntrance({ bindings: B });

module.exports = { classifierFor, acceptValueResult };
