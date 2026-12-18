'use strict';
// The rows of connection.list (operations/connection-list.js), moved verbatim from scripts/list-connections.js: a connection as a row
// whatever source gave it (the SDK's read, or a row of `pac connection list` — the script's parsers hand theirs to mapConnectionRow),
// the environment's connection references as rows, and which connections a reference is bound to. Pure: no read, no clock. The
// order of names is the caller's `compare(a, b)`: the command line has always ordered them by its host's locale (String#localeCompare),
// which the engine does not reach (it answers the same on every host), so the host hands its collation in (connection.list's port).

function normalizeHeader(header) {
  return String(header).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function mapConnectionRow(row) {
  const normalized = {};
  for (const [key, value] of Object.entries(row)) {
    normalized[normalizeHeader(key)] = value;
  }
  // An identifier is a non-empty STRING, trimmed. A number, an object, an array or whitespace in an id
  // column is not one: kept, it made a row with "both ids" that no connection reference could ever bind.
  const text = (value) => (typeof value === 'string' ? value.trim() : '');

  const connectionId =
    text(normalized.connectionid) ||
    text(normalized.id) ||
    text(normalized.connection) ||
    '';
  const connectorId =
    text(normalized.connectorid) ||
    text(normalized.apiid) ||
    text(normalized.connector) ||
    extractConnectorId(connectionId) ||
    '';
  const displayName =
    text(normalized.connectionname) ||
    text(normalized.displayname) ||
    text(normalized.name) ||
    connectorId ||
    connectionId;

  return { connectorId, connectionId, displayName };
}

function extractConnectorId(connectionId) {
  const match = String(connectionId).match(/(\/providers\/Microsoft\.PowerApps\/apis\/[^/]+)\/connections/i);
  return match ? match[1] : '';
}

// A connection of the SDK as a row of this script's output: the three fields PAC's row has (its Id, API Id and Name columns, which the
// parsers of scripts/list-connections.js read into connectionId, connectorId and displayName). The row goes through the same mapper as a PAC row, so a name is
// trimmed and an empty one falls back to the connector's id exactly as it does there — the two sources give the same row for the same
// connection (measured on a Public environment: the same ids, API ids and names). The SDK's `statuses` and `connectorName` are not
// part of the row PAC gives, so they are not part of this one.
function connectionRowFromSdk(connection) {
  return mapConnectionRow({
    connectionId: connection.connectionId,
    connectorId: connection.connectorId,
    displayName: connection.displayName,
  });
}

function sameConnectionId(a, b) {
  const left = String(a || '').toLowerCase();
  const right = String(b || '').toLowerCase();
  return Boolean(left && right && (left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`)));
}

function refsForConnection(connection, connectionReferences) {
  return connectionReferences.filter((ref) => {
    const sameConnection = sameConnectionId(connection.connectionId, ref.connectionId);
    const sameConnector =
      connection.connectorId &&
      ref.connectorId &&
      String(connection.connectorId).toLowerCase() === String(ref.connectorId).toLowerCase();
    return sameConnection || sameConnector;
  });
}

function sortReadyToBindFirst(connections, connectionReferences, compare) {
  return connections
    .map((connection) => {
      const refs = refsForConnection(connection, connectionReferences);
      // "Ready to bind" means a connectionreference is actually bound to THIS
      // connection (its connectionId matches). Matching only by connectorId is
      // not enough — that reference may be bound to a different connection (or
      // none), so binding a page to it here would not resolve at runtime. The
      // broader `connectionReferences` list still includes connector-id matches
      // for operator convenience.
      const boundRefs = refs.filter((ref) => sameConnectionId(connection.connectionId, ref.connectionId));
      return {
        ...connection,
        readyToBind: boundRefs.length > 0,
        connectionReferences: refs.map((ref) => ref.logicalName),
      };
    })
    .sort((a, b) => {
      if (a.readyToBind !== b.readyToBind) return a.readyToBind ? -1 : 1;
      return compare(String(a.displayName), String(b.displayName));
    });
}

// The `connectionreferences` rows Dataverse answers (`$select=connectionreferencelogicalname,connectorid,connectionid`) as this read's
// references: a row without a logical name is dropped, and the rest are sorted by it. On `connectionreference`, `connectionid` is a
// plain String attribute (not a Dataverse lookup), which is why it is read as `connectionid`.
function referenceRows(rows, compare) {
  return (rows || [])
    .map((row) => ({
      logicalName: row.connectionreferencelogicalname,
      connectorId: row.connectorid,
      connectionId: row.connectionid || null,
    }))
    .filter((row) => row.logicalName)
    .sort((a, b) => compare(String(a.logicalName), String(b.logicalName)));
}

module.exports = {
  normalizeHeader,
  mapConnectionRow,
  extractConnectorId,
  connectionRowFromSdk,
  sameConnectionId,
  refsForConnection,
  sortReadyToBindFirst,
  referenceRows,
};
