'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The bare-V8 realm proof of page.command (page-upload-bare-v8.test.js) catches a Node global reached on the command's path: a
// `process.env` read planted, in a copy of the engine, in the operation or in the rule it runs, at its argument checks and at its run
// (helpers/page-upload-realm-cases.js MUTANT_GROUPS.command). page.upload's plants: page-upload-bare-v8-mutants-upload.test.js.
const test = require('node:test');
const { mutantProof } = require('./helpers/page-upload-realm-cases.js');

test('the realm proof catches page.command when the operation or its rule reaches a Node global (process.env)', () => mutantProof('command'));
