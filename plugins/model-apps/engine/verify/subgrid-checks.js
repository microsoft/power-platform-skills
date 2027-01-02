'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Where a declared subgrid sits on its form, and which view it shows.

const { odataLit } = require('../contract/odata.js');
const { formLayoutNames, subgridRelationshipName } = require('../contract/app-spec.js');
const { FULL_BUILD } = require('../contract/form-timeline.js');
const { placementOf, resolvePlacement, columnSequence, neighbourOf, tokenLabel, findGridSection } = require('../contract/form-subgrid-placement.js');

// The view the build embeds in a sub-grid of a declared form, resolved the way the build resolves it (sdk-build.js
// subgridViewId): the spec view the sub-grid names on its child table, else the first spec view of that table, else the
// table's default public view. A spec view is found in the environment by its (table, name), exactly one row; the default
// view as the build finds it (the `isdefault` row of the table's public views, else the first). Answers { id }, or
// { missing } when a view the spec declares is not in the environment (the grid the build would embed cannot be there),
// or { unverified } when the answer is ambiguous, unreadable or empty: never an unconstrained target.
// A DECLARED spec view (views[].reconcile "declared") with a managed binding or a viewId pin is identified as the top-level view check
// identifies it (viewIdentity), never by its name: the build embeds the id it holds for that (table, name), which is the LAST
// declaration of that name (sdk-build.js records created views by table and name, so a later twin overwrites an earlier one) - so
// that declaration's identity is the one asked. One unsettled, or contradicted by its pin, leaves the host out as unverified; a
// bound or pinned row is read by its id alone and must be a public view (querytype 0) of the child table, its name not compared,
// so a view a maker renamed is still the view and a namesake made beside it is never taken in its place. A view with neither a
// binding nor a pin keeps the name read below - except one of several declared views sharing its name (#845), whose identity the
// group's proof gives (`viewIdentity` may answer a promise): the row at its observed stable id, read the same way, or none, and
// then the host is left out as unverified. A row a distinct-row witness found is never compared: it is no declaration's own.
// `recordedOf('view', view)`: what the build recorded for it, by which a view whose name is another one in this account's language is still found.
async function resolveSubgridView(spec, sg, child, read, viewIdentity, recordedOf = () => undefined) {
  if (!read || typeof read.queryRecords !== 'function') return { unverified: 'this reader cannot read views' };
  const own = (spec.views || []).filter((v) => v && v.entity && String(v.entity).toLowerCase() === child);
  const named = (sg.view && own.find((v) => v.name === sg.view)) || own[0];
  if (named) {
    const label = `the view '${named.name}' of '${child}' that the sub-grid shows`;
    const target = own.filter((v) => v.name === named.name).pop();
    const who = typeof viewIdentity === 'function' ? await viewIdentity(target) : null;
    if (who && (who.open || who.conflict)) return { unverified: `${label}: ${who.open || who.conflict}; the requested host target was not compared` };
    if (who) return boundSubgridView(read, child, label, who);
    let rows;
    try {
      rows = await read.queryRecords('savedquery', { select: ['savedqueryid'], filter: `returnedtypecode eq '${odataLit(child)}' and name eq '${odataLit(named.name)}' and querytype eq 0`, top: 2 });
    } catch (error) {
      return { unverified: `${label} could not be read: ${String((error && error.message) || error)}` };
    }
    rows = rows || [];
    const recorded = recordedOf('view', target);
    const found = rows.map((row) => row.savedqueryid);
    if (recorded && require('../state/deployed-baseline.js').namesAnother(recorded, found)) {
      try {
        rows = (await require('../features/stored-texts.js').recordedViews(read, { table: child, name: named.name }, found, recorded)).map((id) => ({ savedqueryid: id }));
      } catch (error) {
        return { unverified: `${label} could not be read: ${String((error && error.message) || error)}` };
      }
    }
    if (!rows.length) return { missing: `${label} is not in the environment` };
    if (rows.length > 1 || !rows[0].savedqueryid) return { unverified: `${label} could not be identified: more than one view answers its name` };
    return { id: rows[0].savedqueryid };
  }
  let rows;
  try {
    rows = await read.queryRecords('savedquery', { select: ['savedqueryid', 'isdefault'], filter: `returnedtypecode eq '${odataLit(child)}' and querytype eq 0`, top: 20 });
  } catch (error) {
    return { unverified: `the default view of '${child}' that the sub-grid shows could not be read: ${String((error && error.message) || error)}` };
  }
  const def = (rows || []).find((r) => r.isdefault) || (rows || [])[0];
  return def && def.savedqueryid ? { id: def.savedqueryid } : { unverified: `'${child}' has no public view the sub-grid could show` };
}
// A sub-grid's declared view, read by the id its binding or pin gives (`who` from viewIdentity: { id, by }). The answer, e.g.
// [{ savedqueryid: '<guid>', returnedtypecode: 'contoso_child', querytype: 0 }], must be that one row, on the child table, a public
// view: savedquery querytype 0 (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/savedquery#querytype-choicesoptions),
// which a reader may give as a number or a numeric string. Anything else is a host the build's grid cannot show ({ missing }); only
// a read that throws is { unverified }. Never followed by a read by name or of the default view.
async function boundSubgridView(read, child, label, who) {
  let rows;
  try {
    rows = await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'querytype'], filter: `savedqueryid eq ${odataGuid(who.id)}`, top: 1 });
  } catch (error) {
    return { unverified: `${label} could not be read: ${String((error && error.message) || error)}` };
  }
  if (Array.isArray(rows) && rows.length === 0) return { missing: `${label}: ${who.by} was not found on its table; a view of the same name is not taken in its place` };
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!row || typeof row !== 'object') return { missing: `${label}: ${who.by} could not be identified: the read did not return one view row` };
  const id = String(row.savedqueryid || '').trim().toLowerCase().replace(/^\{|\}$/g, '');
  if (id !== who.id) return { missing: `${label}: the read of ${who.by} answered another row; a view of the same name is not taken in its place` };
  if (row.returnedtypecode == null || row.returnedtypecode === '' || row.querytype == null || row.querytype === '') return { missing: `${label}: ${who.by} was read without its table or query type` };
  if (String(row.returnedtypecode).toLowerCase() !== child || Number(row.querytype) !== 0) {
    return { missing: `${label}: ${who.by} is not a public view of '${child}' (table '${row.returnedtypecode}', query type ${row.querytype})` };
  }
  return { id: who.id };
}
// Whether each sub-grid that declares where it goes (`tab` / `column` / `after` / `before`) is where the spec
// puts it on the DEPLOYED form: in the form-column of its anchor and DIRECTLY beside it (or beside the grid
// anchored there ahead of it - see neighbourOf), or in the tab (and column) it names. The build converges these,
// so a grid still elsewhere means the fix was not applied - the same reason every other placement is verified,
// and the reason this is judged against what the form really holds rather than against the build's report.
// `match` says where the layout's tabs and sections are on the deployed form: { tab(specIndex) -> deployed index,
// section(name) -> { ti, ci, si } }, each undefined when absent. A grid with no placement is not checked.
function subgridPlacementChecks(spec, f, deployed, match) {
  const placed = [];
  for (const sg of f.subgrids || []) {
    const raw = placementOf(sg);
    if (!raw || !sg.childEntity) continue;
    const rel = subgridRelationshipName(spec, f.entity, sg.childEntity);
    if (rel) placed.push({ raw, rel, key: rel.toLowerCase(), child: String(sg.childEntity).toLowerCase() });
  }
  if (!placed.length) return [];
  const layout = formLayoutNames(f);
  // The anchored grids of each layout form-column, in declared order: what the build's sequence is made of.
  const groups = new Map();
  const resolvedOf = new Map();
  for (const p of placed) {
    const resolved = resolvePlacement(layout, p.raw);
    resolvedOf.set(p, resolved);
    if (!resolved.ok || !resolved.anchor) continue;
    const key = `${resolved.tabIndex}:${resolved.columnIndex}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ key: p.key, [resolved.anchor.side]: resolved.anchor.name });
  }
  const tabName = (ti) => String((deployed[ti] || {}).name || `#${ti + 1}`);
  const out = [];
  const judged = new Set();
  for (const p of placed) {
    const resolved = resolvedOf.get(p);
    const name = `sub-grid ${p.child}`;
    const fail = (detail) => out.push({ name, ok: false, detail });
    // A form holds one grid per relationship, and the spec gate refuses an entry that places a grid a second time. A
    // spec that reaches verify without the gate must not PASS such an entry: the grid sits where the first one puts it,
    // so the later entry's placement was never what the build honoured.
    if (judged.has(p.key)) { fail(`the sub-grid for ${p.rel} is listed more than once, and a form holds one grid per relationship \u2014 only the first entry's placement is checked`); continue; }
    judged.add(p.key);
    if (!resolved.ok) { fail('its placement does not resolve against the layout this spec declares'); continue; }
    const at = findGridSection(deployed, p.rel);
    if (!at) { fail(`the grid for relationship ${p.rel} is not on the deployed form`); continue; }
    const problems = [];
    if (resolved.anchor) {
      const anchor = match.section(resolved.anchor.name);
      if (!anchor) { fail(`its anchor section '${resolved.anchor.name}' is not on the deployed form, so where the grid sits cannot be proven`); continue; }
      if (at.ti !== anchor.ti || at.ci !== anchor.ci) {
        problems.push(`the grid is in tab '${tabName(at.ti)}' form-column ${at.ci + 1}, but the spec places it ${resolved.anchor.side} section '${resolved.anchor.name}', in tab '${tabName(anchor.ti)}' form-column ${anchor.ci + 1}`);
      } else {
        const key = `${resolved.tabIndex}:${resolved.columnIndex}`;
        const seq = columnSequence(layout[resolved.tabIndex].columns[resolved.columnIndex].sections, groups.get(key) || []);
        // Where a token of the sequence sits on the deployed form-column of the anchor. A grid counts only in the
        // section the build owns: one a maker put in a section of their own is nothing the build places by.
        const siOf = (token) => {
          if (token.section !== undefined) {
            const hit = match.section(token.section);
            return hit && hit.ti === anchor.ti && hit.ci === anchor.ci ? hit.si : undefined;
          }
          const hit = findGridSection(deployed, token.grid);
          return hit && hit.engine && hit.ti === anchor.ti && hit.ci === anchor.ci ? hit.si : undefined;
        };
        const near = neighbourOf(seq, p.key, (token) => siOf(token) !== undefined);
        if (!near) { fail(`its anchor section '${resolved.anchor.name}' is not on the deployed form, so where the grid sits cannot be proven`); continue; }
        const refSi = siOf(near.token);
        const wantSi = near.side === 'after' ? refSi + 1 : refSi - 1;
        if (at.si !== wantSi) {
          const sections = deployed[anchor.ti].columns[anchor.ci].sections || [];
          const ref = tokenLabel(near.token, (gridKey) => (placed.find((q) => q.key === gridKey) || {}).child);
          const from = near.side === 'after' ? refSi + 1 : at.si + 1;
          const between = near.side === 'after' ? sections.slice(refSi + 1, at.si) : sections.slice(at.si + 1, refSi);
          const names = between.map((s, i) => `'${s.name || `#${from + i + 1}`}'`).join(', ');
          const wrongSide = near.side === 'after' ? at.si < refSi : at.si > refSi;
          problems.push(wrongSide
            ? `the grid is ${near.side === 'after' ? 'above' : 'below'} ${ref} in tab '${tabName(anchor.ti)}' form-column ${anchor.ci + 1}, but the spec places it directly ${near.side} it`
            : `the grid is not directly ${near.side} ${ref} in tab '${tabName(anchor.ti)}' form-column ${anchor.ci + 1}: ${names} ${between.length === 1 ? 'sits' : 'sit'} between them`);
        }
      }
    } else {
      const ti = match.tab(resolved.tabIndex);
      if (ti === undefined) { fail(`tab '${layout[resolved.tabIndex].name}' is not on the deployed form, so where the grid sits cannot be proven`); continue; }
      if (at.ti !== ti) problems.push(`the grid is in tab '${tabName(at.ti)}', but the spec places it in tab '${tabName(ti)}'`);
      else if (resolved.columnIndex !== undefined && at.ci !== resolved.columnIndex) problems.push(`the grid is in form-column ${at.ci + 1} of tab '${tabName(ti)}', but the spec places it in form-column ${resolved.columnIndex + 1}`);
    }
    // What to do about a grid that is not where the spec puts it depends on whether a build will move it: it moves the
    // section it owns (a `section_grid_*` host) and leaves a grid a maker put in a section of their own. A full build -
    // `--changed-only` skips a spec that has not changed, which a form an older build left never reaches the fix by.
    const advice = at.engine
      ? `run ${FULL_BUILD} to move it`
      : 'it sits in a section a build did not create, so a build leaves it there \u2014 move that section in the maker, or delete it to let a build place a grid of its own';
    out.push({ name, ok: problems.length === 0, detail: problems.length ? `deployed where the spec does not place it \u2014 ${problems.join('; ')} \u2014 ${advice}` : '' });
  }
  return out;
}

module.exports = { resolveSubgridView, subgridPlacementChecks };
