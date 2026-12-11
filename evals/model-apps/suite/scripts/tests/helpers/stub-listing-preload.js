'use strict';
// A `node --require` preload that changes how ONE folder lists, without touching the folder, as the STUB_LISTING_* variables of the
// spawned process say (helpers/stub-listing.js, which says what each does and is also run in process around the apply's resolver).
require('./stub-listing.js').install(process.env);
