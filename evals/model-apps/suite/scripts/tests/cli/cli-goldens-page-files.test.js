'use strict'; // @test area=cli layer=entry kind=golden
// Pins the output of the local page tools (check-page-files, check-griffel-styles, the genpage plan, manifest and worker-output
// writers) over the committed samples and evaluation fixtures. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { cliGoldenSuite } = require('../helpers/cli-goldens-suite.js');

cliGoldenSuite('page-files', require('../helpers/cli-cases-page-files.js')());
