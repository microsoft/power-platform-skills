'use strict'; // @test area=cli layer=entry kind=golden
// Pins the output of the scripts that write generative pages and data (genpage, genpage-upload, genpage-base, genpage-shared-check,
// data-fix) over the fake page tables and the fake organization. Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const { cliGoldenSuite } = require('../helpers/cli-goldens-suite.js');
const w = require('../helpers/cli-cases-env-writes.js');

cliGoldenSuite('env-writes-pages', [w.genpage, w.genpageUpload, w.genpageBase, w.genpageSharedCheck, w.dataFix].flatMap((f) => f()));
