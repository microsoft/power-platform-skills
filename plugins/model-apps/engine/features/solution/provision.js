'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// Creating a Dataverse solution: choose its publisher, then create it. The logic of scripts/provision-solution.js, moved here so the
// hosting worker runs the same steps; it reaches the environment only through the two functions it is handed (the maker SDK's
// queryRecords and createSolution on the command line, the host's environment port when hosted), so it carries no Node.
// Solutions are containers for tables, columns, relationships, model-driven apps and other customizations; every new component
// lands in exactly one. See: https://learn.microsoft.com/en-us/power-platform/alm/solution-concepts-alm
const { odataLit } = require('../../contract/odata.js');

// A solution's unique name: a letter, then letters, digits or underscores (no hyphens, no spaces). Dataverse answers it lower-case
// whatever was submitted.
const UNIQUE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
// Frozen, and copied into each request: a port that edits the options it is handed must not change what the next query asks for.
const PUBLISHER_COLUMNS = Object.freeze(['publisherid', 'uniquename', 'customizationprefix']);

const uniqueNameProblem = (uniqueName) => (UNIQUE_NAME.test(uniqueName)
  ? null
  : `uniqueName "${uniqueName}" must start with a letter and contain only letters, digits, and underscores (no spaces or hyphens)`);

/**
 * The publisher the solution is made under: the one named, else the environment's default publisher, else any customizable one.
 * @param {(table: string, options: object) => Promise<object[]>} query the SDK's queryRecords
 * @param {string|null} publisherUniqueName
 * @returns {Promise<{publisherid: string, uniquename: string, customizationprefix: string}|null>}
 */
async function findPublisher(query, publisherUniqueName) {
  if (publisherUniqueName) {
    const rows = await query('publisher', { select: [...PUBLISHER_COLUMNS], filter: `uniquename eq '${odataLit(publisherUniqueName)}'`, top: 1 });
    return rows && rows.length > 0 ? rows[0] : null;
  }

  // The environment's default publisher is the Default solution's publisher: that solution always exists, and its publisher IS the
  // default. The organization record's `_defaultpublisherid_value` is not usable on every API version (it answers 400 on some
  // environments), so it is not read.
  let defaultPublisherId;
  try {
    const solRows = await query('solution', { select: ['_publisherid_value'], filter: "uniquename eq 'Default'", top: 1 });
    defaultPublisherId = solRows && solRows.length > 0 ? solRows[0]._publisherid_value : null;
  } catch { /* A refused Default-solution read leaves the fallback available. */ }
  if (defaultPublisherId) {
    const filter = `publisherid eq ${odataGuid(defaultPublisherId)}`;
    try {
      const pubRows = await query('publisher', { select: [...PUBLISHER_COLUMNS], filter, top: 1 });
      if (pubRows && pubRows.length > 0) return pubRows[0];
    } catch { /* A refused publisher read leaves the fallback available, but an invalid ID does not. */ }
  }

  // Last resort, used only when the probe above found nothing (rare): any publisher that is not read-only.
  const fallbackRows = await query('publisher', { select: [...PUBLISHER_COLUMNS], filter: 'isreadonly eq false', top: 1 });
  return fallbackRows && fallbackRows.length > 0 ? fallbackRows[0] : null;
}

const noPublisher = (publisherUniqueName) => (publisherUniqueName
  ? `No publisher '${publisherUniqueName}' found. Specify a valid --publisher.`
  : 'No publisher found in this environment. Specify --publisher <uniqueName>.');

/** The createSolution request for `input` under `publisher`; the description and version defaults are the released ones. */
const solutionRequest = (input, publisher) => ({
  uniqueName: input.uniqueName,
  friendlyName: input.friendlyName,
  description: input.description || `${input.friendlyName} (created by Power Platform model-apps)`,
  version: input.version || '1.0.0.0',
  publisherId: publisher.publisherid,
});

module.exports = { UNIQUE_NAME, uniqueNameProblem, findPublisher, noPublisher, solutionRequest };
