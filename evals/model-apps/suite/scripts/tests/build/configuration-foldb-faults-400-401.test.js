'use strict'; // @test area=build layer=unit kind=golden
// The faults of the protected configuration route (host/configuration-protected.js through host/configuration-build.js), pinned against
// answers recorded from the code before it moved into the engine (fixtures/configuration-foldb-faults.json): each of the nine writes
// of a first protected build is faulted in turn, then the next build runs twice with nothing faulted. The fault kinds are dealt over
// three files so each runs well inside a file's time on a slow runner (helpers/configuration-foldb-fault-groups.js).
// This file: a 400 refusal with a Dataverse code, and 401. The others: configuration-foldb-faults.test.js, -412-500.test.js.
//
// CONFIGURATION_FOLDB_FAULTS_RECORD=1 rewrites this file's sections of the fixture; only ever from the code the pins are meant to hold.
require('../helpers/configuration-foldb-fault-groups.js').protectedFaultPins('400-401');
