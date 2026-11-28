'use strict';

const publishOf = (...tables) => JSON.stringify({ ParameterXml: `<importexportxml><entities>${tables.map((table) => `<entity>${table}</entity>`).join('')}</entities></importexportxml>` });
const firstProbeOffer = 1;

// The same approval governs the both-routes comparison and the no-history replay.
const gateAtEntryClient = {
  declared: 'a publish trimmed after its call was prepared is refused, not sent trimmed',
  omitted: {
    index: 0,
    offer: firstProbeOffer,
    method: 'POST',
    url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml',
    body: publishOf('contoso_milestone'),
  },
  engineEndings: [
    { ev: 'no-send', o: firstProbeOffer },
    { ev: 'settle', o: firstProbeOffer, error: {
      name: 'Error',
      code: 'gate-scope-refused',
      message: 'a request was not handed off: the publication barrier trimmed it after its port call was prepared, and a prepared call is not trimmed',
    } },
  ],
};

module.exports = { gateAtEntryClient, publishOf };
