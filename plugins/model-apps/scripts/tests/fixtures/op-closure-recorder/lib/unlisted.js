'use strict';
// A new port maker nobody listed: until it is, its call is the operation's like any other export's.
function newPort() { return Object.freeze({ read: () => 1 }); }

module.exports = { newPort };
