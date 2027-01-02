'use strict'; // @test area=build layer=entry kind=behaviour
// What the build command says of the views and forms it saved when it stops on a publish it cannot account for (engine/build/build-halts.js stoppedAfterEarlierAttempts). It
// reads nothing there, and the publish may have taken effect, so it never says that the old copy is still served.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mainRun, PUBLISH, PROJECT } = require('../helpers/engine-entry-route.js');
const org = require('../helpers/route-oracle-org.js');

// The publish of the tables and the app together, at the end of a build, sent and answered with nothing that proves anything.
for (const [what, answerIt] of [['was lost', () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }], ['proves nothing', () => ({ statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040255', message: 'The transaction of the SQL command has already been rolled back or committed.' } }) })]]) {
  test(`a build that stops on a publish whose answer ${what} does not say that the old copy is still served`, async (t) => {
    const spec = org.spec({ entities: [PROJECT], views: [{ entity: 'contoso_project', name: 'Open projects', columns: ['contoso_name'] }], appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_project', title: 'Projects' }] }] }] } });
    const orgOf = org.makeOrg();
    let met = 0;
    const run = await mainRun(t, spec, { orgOf, argv: PUBLISH, answer: async (req, text) => (/\/PublishXml$/.test(req.url) && /<entities>.*<appmodules>/.test(text) ? (met += 1, answerIt()) : null) });
    const said = [run.settled.thrown && run.settled.thrown.message, run.run.cli.stderrText()].join('\n');
    assert.notEqual(run.settled.exitCode, 0);
    assert.equal(met, 1, said.slice(-3000));
    assert.match(said, /the build stopped and sends nothing more in this run; .* the change is SAVED, and whether it was published is not confirmed; the next build publishes it/, said.slice(-3000));
    assert.doesNotMatch(said, /still serves|did not publish|before its publish phase/);
  });
}
