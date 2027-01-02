'use strict'; // @test area=build layer=unit kind=golden
// The read-only recovery command (scripts/configuration-recovery.js) and the receipt guards (host/configuration-create-guard.js) after
// a fault at each write of the default create writer (host/configuration-create-writer.js through host/configuration-build.js), pinned
// against answers recorded from the code before it moved into the engine (fixtures/configuration-foldb-recovery.json): each of the
// twelve writes of a first default build in turn is faulted, then the guards answer, `inspect` reads the workspace, each open unit is
// prepared and resolved, the guards and `inspect` answer again, and the next build runs. The cases are dealt over two files so each
// runs well inside a file's time on a slow runner (helpers/configuration-foldb-fault-groups.js).
// This file: an answer lost, then defer once the App Spec no longer declares its root; a 500 without committing, then
// accept-current. The other: configuration-foldb-recovery.test.js.
//
// CONFIGURATION_FOLDB_RECOVERY_RECORD=1 rewrites this file's sections of the fixture; only ever from the code the pins are meant to hold.
require('../helpers/configuration-foldb-fault-groups.js').recoveryPins('defer-500');
