'use strict'; // @test area=cli layer=entry kind=golden
// Pins the output of the scripts that read an environment, over the fake Power Platform and with no `az` on PATH: their command-line
// contract, their offline paths and their answer to each refusal. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { cliGoldenSuite } = require('../helpers/cli-goldens-suite.js');

cliGoldenSuite('env-reads', require('../helpers/cli-cases-env-reads.js').all());
