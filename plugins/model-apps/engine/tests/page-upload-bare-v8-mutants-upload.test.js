'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The bare-V8 realm proof of page.upload (page-upload-bare-v8.test.js) catches a Node global reached on the upload's path: a
// `process.env` read planted, in a copy of the engine, in the operation, in the rule it runs, or in the checks before the deploy
// (helpers/page-upload-realm-cases.js MUTANT_GROUPS.upload). page.command's plants: page-upload-bare-v8-mutants-command.test.js.
const test = require('node:test');
const { mutantProof } = require('./helpers/page-upload-realm-cases.js');

test('the realm proof catches page.upload when the operation, its rule or its checks reach a Node global (process.env)', () => mutantProof('upload'));
