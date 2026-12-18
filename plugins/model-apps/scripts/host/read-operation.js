'use strict';
// How a command-line read entry runs its engine read operation: through the engine's one pipeline (createNodeEngine — the command
// line's `local` profile, full diagnostics) with the ports the entry binds, answering what the entry's code answered before the
// operation existed. The result is handed back; a failure is thrown — under 'full' the very error the operation threw or attached
// (the envelope's `cause`), so the entry's own catch and cleanup see it as before; a refusal with no cause as an Error carrying the
// engine's code and message.
const { createNodeEngine } = require('./engine-node-core.js');

async function runReadOperation(op, input, ports) {
  const answer = await createNodeEngine({ env: process.env, ...ports }).run({ op, input });
  if (answer.ok) return answer.result;
  if ('cause' in answer.error) throw answer.error.cause;
  throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
}

module.exports = { runReadOperation };