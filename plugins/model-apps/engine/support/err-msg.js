'use strict';
// The readable message of an SDK error, an exception or a thrown string — what a teardown line or an error entry says about it.
function errMsg(err) {
  if (err && err.message) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

module.exports = { errMsg };
