'use strict';
// A provision double for reconcileUnconfirmedPin (engine/features/app/app-pin-recovery.js): the reads it makes of the app's layer and its
// intended components, and the workspace calls of a repair. Shared by app-pin-recovery.test.js and the known gaps of
// push-consumers-differential.test.js, which hand its repair a real push outcome.
const { APP, FORM_A, FORM_B, META } = require('./app-membership-sdk.js');
const { VIEW, CHART } = require('./app-pin-server.js');

const LAYER = '11111111-0000-4000-8000-0000000000aa';
const MAIN = { contoso_item: [FORM_A] };
const UNKNOWN = `APP_PIN_OUTCOME_UNKNOWN: App '${APP}': the change set adding its components was sent, but its answer was lost (Request failed: HTTP request timed out); it may have committed, and nothing was re-sent.`;
const lostPin = (extra = []) => ({ saved: true, warnings: [UNKNOWN, ...extra] });
const intent = (more = {}) => ({ tables: ['contoso_item'], forms: [], views: [], charts: [], dashboards: [], mainFormsByTable: MAIN, ...more });

// members: the `type:objectid` keys the current layer holds; reads: overrides by path fragment → response.
function double({ members = [], reads = {}, componentRows } = {}) {
  const calls = [];
  const state = { members: new Set(members), artifact: { components: {} } };
  const ok = (value) => ({ status: 200, body: { value } });
  const dataverse = {
    get: async (path) => {
      calls.push(['get', path]);
      for (const [fragment, response] of Object.entries(reads)) if (path.includes(fragment)) return typeof response === 'function' ? response() : response;
      if (path.startsWith('/EntityDefinitions')) return { status: 200, body: { MetadataId: META.contoso_item, EntitySetName: 'contoso_items' } };
      if (path.startsWith('/appmodules/')) return ok([{ appmoduleid: APP, appmoduleidunique: LAYER, componentstate: 0 }]);
      if (path.startsWith('/systemforms')) return ok([{ formid: FORM_A }, { formid: FORM_B }]);
      if (path.startsWith('/savedqueries')) return ok([{ savedqueryid: VIEW }]);
      if (path.startsWith('/savedqueryvisualizations')) return ok([{ savedqueryvisualizationid: CHART }]);
      if (path.startsWith('/appmodulecomponents')) {
        return ok(componentRows || [...state.members].map((key) => ({ componenttype: Number(key.split(':')[0]), objectid: key.split(':')[1] })));
      }
      return { status: 404, body: {} };
    },
  };
  const writes = () => calls.filter(([kind]) => kind !== 'get' && kind !== 'getArtifact');
  return {
    calls, state, writes,
    provision: {
      dataverse,
      fetchArtifact: async (type, id, options) => { calls.push(['fetchArtifact', type, id, options]); state.artifact = { components: {} }; },
      getArtifact: async () => { calls.push(['getArtifact']); return JSON.parse(JSON.stringify(state.artifact)); },
      addElement: async (type, id, pointer, value) => { calls.push(['addElement', pointer]); Object.assign(state.artifact, JSON.parse(JSON.stringify(value))); },
      updateElement: async (type, id, pointer, value) => { calls.push(['updateElement', pointer]); state.artifact.components = JSON.parse(JSON.stringify(value)); },
    },
  };
}

module.exports = { LAYER, MAIN, UNKNOWN, lostPin, intent, double };
