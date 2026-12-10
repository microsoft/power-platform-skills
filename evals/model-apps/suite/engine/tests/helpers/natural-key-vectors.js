'use strict';
// Scenarios of the readers by natural key, written against the modules handed in, so the same scenarios run on Node and on the engine's
// own modules in the bare-V8 realm (helpers/hosted-realm.js).
//
//   overlapAnswers  the managed download's persona proof (engine/features/app/persona-restore.js createPersonaProver) over an app whose
//                   role association answers the SAME role on page one and on page two. A paged answer can repeat a row (a page edited
//                   between reads, a retried page served twice), and the download reads that answer as ok: the role is the app's, every
//                   later privilege read is made, and the persona it writes is the one a single page gives. That is recorded from the
//                   code as it is (scripts/tests/fixtures/natural-key-overlap-golden.json), so a variant that refuses or drops the
//                   repeat - which skips the privilege reads and leaves the persona out of the spec - fails it.
// Plain JavaScript with no host API; every input is made here, in the realm the scenarios run in.

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT_BU = 'b0000000-0000-4000-8000-000000000001';
const SOL_ID = 'c0000000-0000-4000-8000-000000000001';
const ROLE_ID = 'a0000000-0000-4000-8000-000000000001';
const APP_ID = 'e0000000-0000-4000-8000-000000000001';
const PG = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ASSOCIATION = `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`;
const ASSOCIATION_PAGE_2 = `${ORIGIN}/api/data/v9.2/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=p2`;

// The privileges each table exposes, as getEntityPrivileges answers them.
const SCOPES = ['user', 'businessUnit', 'parentChild', 'organization'];
const PRIVS = {
  account: [['Create', 1], ['Read', 2], ['Write', 3], ['Delete', 4]].map(([type, n]) => ({ privilegeId: PG(n), name: `prv${type}Account`, privilegeType: type, scopes: SCOPES })),
  appmodule: [{ privilegeId: PG(21), name: 'prvReadAppModule', privilegeType: 'Read', scopes: SCOPES }],
};

// The values an answer holds, as JSON can carry them: a Map as its entries, a Set as its members, undefined as null.
function plain(value) {
  if (value === undefined) return null;
  return JSON.parse(JSON.stringify(value, (_k, v) => {
    if (v instanceof Map) return { map: [...v.entries()] };
    if (v instanceof Set) return { set: [...v] };
    return v;
  }));
}

async function settled(fn) {
  try {
    return { value: plain(await fn()) };
  } catch (error) {
    return { error: { name: error && error.name, message: String(error && error.message) } };
  }
}

// An SDK made in the scenario's realm: the records reads by table, getEntityPrivileges by table, and a `dataverse` client whose `get`
// answers the metadata read and the association's first page, and whose `getAbsolute` answers the association's later pages. Every
// call is logged, in order.
function personaSdk({ marker, associationPages }) {
  const calls = [];
  const rows = {
    businessunit: [{ businessunitid: ROOT_BU }],
    role: [{ roleid: ROLE_ID, name: 'Agent', description: marker, ismanaged: false }],
    solution: [{ solutionid: SOL_ID }],
    solutioncomponent: [{ objectid: ROLE_ID, componenttype: 20, rootcomponentbehavior: 0 }],
    appmodule: [{ appmoduleid: APP_ID }],
    roleprivileges: [1, 2, 3, 4, 21].map((n) => ({ privilegeid: PG(n), privilegedepthmask: 8 })),
  };
  const tables = { value: Object.entries(PRIVS).map(([t, ps]) => ({ LogicalName: t, Privileges: ps.map((p) => ({ PrivilegeId: p.privilegeId, Name: p.name })) })) };
  const page = (index) => {
    const body = { value: associationPages[index] };
    if (index + 1 < associationPages.length) body['@odata.nextLink'] = ASSOCIATION_PAGE_2.replace('p2', `p${index + 2}`);
    return { status: 200, headers: {}, body };
  };
  return {
    calls,
    queryRecords: async (table, options) => { calls.push(['queryRecords', table, plain(options)]); return rows[table]; },
    getEntityPrivileges: async (table) => { calls.push(['getEntityPrivileges', table]); return PRIVS[table]; },
    dataverse: {
      get: async (url) => {
        calls.push(['get', url]);
        if (url.startsWith('/EntityDefinitions')) return { status: 200, headers: {}, body: tables };
        if (url === ASSOCIATION) return page(0);
        return { status: 404, headers: {}, body: { error: { message: 'not scripted' } } };
      },
      getAbsolute: async (url) => {
        calls.push(['getAbsolute', url]);
        const m = /\$skiptoken=p(\d+)$/.exec(url);
        return m ? page(Number(m[1]) - 1) : { status: 404, headers: {}, body: { error: { message: 'not scripted' } } };
      },
    },
  };
}

// `single`: the role on page one alone. `overlap`: the same role again on page two. `overlapCase`: again on page two, in capitals
// and braced, as an association row may spell it.
const OVERLAP_CASES = {
  single: [[{ roleid: ROLE_ID }]],
  overlap: [[{ roleid: ROLE_ID }], [{ roleid: ROLE_ID }]],
  overlapCase: [[{ roleid: ROLE_ID }], [{ roleid: `{${ROLE_ID.toUpperCase()}}` }]],
};

/**
 * @param {{ createPersonaProver: Function }} personaRestore - engine/features/app/persona-restore.js
 * @param {string} marker - contract/app-spec.js SDK_ROLE_MARKER: the description a role a build made carries
 */
async function overlapAnswers(personaRestore, marker) {
  const out = {};
  for (const [label, associationPages] of Object.entries(OVERLAP_CASES)) {
    const sdk = personaSdk({ marker, associationPages });
    const prover = personaRestore.createPersonaProver({ sdk, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_sol' });
    const proof = await settled(() => prover.prove('Agent'));
    const held = proof.value && proof.value.ok ? await prover.prove('Agent') : null;
    out[label] = {
      proof,
      // The bytes the download writes into the spec for this persona.
      personaBytes: proof.value && proof.value.ok ? JSON.stringify(proof.value.persona) : null,
      grantsAccount: held ? await settled(() => prover.flowGrantsMissing(held, 'account')) : null,
      calls: plain(sdk.calls),
    };
  }
  return out;
}

module.exports = { overlapAnswers, OVERLAP_CASES, ORIGIN, APP_ID, ROLE_ID, ASSOCIATION, ASSOCIATION_PAGE_2, plain, settled };
