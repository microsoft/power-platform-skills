'use strict';
// Order the entities so that any entity referenced by a OneToMany relationship is
// inserted before the entity that references it (parents before children). A simple
// Kahn topological sort over the relationship edges; entities not in any relationship
// keep their declared order. Cycles (shouldn't happen for 1:N hierarchies) fall back
// to declared order for the unresolved tail.
function topoOrderEntities(spec) {
  const entities = spec.entities || [];
  const byLower = new Map(entities.map((e) => [e.schemaName.toLowerCase(), e]));
  // edge: referenced (parent) -> referencing (child). child depends on parent.
  const deps = new Map(entities.map((e) => [e.schemaName.toLowerCase(), new Set()]));
  for (const rel of spec.relationships || []) {
    if (rel.type !== 'OneToMany') {
      continue;
    }
    const parent = String(rel.referenced || '').toLowerCase();
    const child = String(rel.referencing || '').toLowerCase();
    if (byLower.has(parent) && byLower.has(child) && parent !== child) {
      deps.get(child).add(parent);
    }
  }
  const ordered = [];
  const done = new Set();
  // Preserve declared order among ready nodes for determinism.
  let progressed = true;
  while (ordered.length < entities.length && progressed) {
    progressed = false;
    for (const e of entities) {
      const key = e.schemaName.toLowerCase();
      if (done.has(key)) {
        continue;
      }
      const unmet = [...deps.get(key)].some((d) => !done.has(d));
      if (!unmet) {
        ordered.push(e);
        done.add(key);
        progressed = true;
      }
    }
  }
  // Append any remaining (cyclic) entities in declared order.
  for (const e of entities) {
    if (!done.has(e.schemaName.toLowerCase())) {
      ordered.push(e);
    }
  }
  return ordered;
}

// Find an entity by its logical name (case-insensitive). Used by entity-set resolver
// and sample-data parent-lookup. Exported to eliminate duplication (was defined inline
// in both entity-provision.js and sdk-build.js).
function entityByLogical(spec, logical) {
  const l = String(logical).toLowerCase();
  return (spec.entities || []).find((e) => e.schemaName.toLowerCase() === l);
}

// Alternate keys over a lookup that a relationship of the spec makes. The build makes such a key after the relationships: before, the column is not there and Dataverse refuses the key (live)
//   400 { "error": { "code": "0x80040203", "message": "Attribute(s) contoso_logref not found for the Entity" } }
// and as the build stopped there, no run ever got as far as making the lookup. Right after the relationship's 204 the same create is answered 204 (live). The build, both plans and the authoring check ask here, so they
// cannot disagree about it. `lookupsMadeFor`: the logical names of the lookup columns the spec's 1:N relationships make on `entity`; `keyWaitsForLookup`: whether `key`, one of its alternate keys, holds one.
function lookupsMadeFor(spec, entity) {
  const lower = (name) => String(name).toLowerCase();
  const made = ((spec && spec.relationships) || []).filter((rel) => rel && rel.type === 'OneToMany' && rel.lookup && rel.lookup.schemaName && lower(rel.referencing) === lower(entity.schemaName));
  return new Set(made.map((rel) => lower(rel.lookup.schemaName)));
}
function keyWaitsForLookup(spec, entity, key) {
  const made = lookupsMadeFor(spec, entity);
  return made.size > 0 && ((key && key.columns) || []).some((column) => made.has(String(column).toLowerCase()));
}

// The relationship rules the data-model phase and the plan share, made over the App Spec contract's lookup label rules: handed in, because
// app-spec.js requires this module.
function relationshipRules({ lookupLabelFor, localizedLabelLcids }) {
  // The lookups whose label the build owns - the spec sets none (ADO 6691205). One predicate shared by
  // the repair pass and planFor, so the steps the pass emits are exactly the steps the plan budgets.
  function lookupsWithDefaultLabel(spec) {
    return ((spec && spec.relationships) || []).filter((rel) => rel && rel.type === 'OneToMany' && rel.lookup && rel.lookup.schemaName
      && lookupLabelFor(spec, rel).source !== 'explicit');
  }

  // The relationships, in the order the data-model phase creates them: those whose lookup label is LOCALIZED -
  // an LCID map, authored or inherited from a localized parent table - first, every other relationship after
  // them, each group in declared order. A label that needs a read of the parent's name is never localized (it is
  // the environment's one string), so the reads that precede a create all belong to the second group - see the
  // loop in provisionDataModel for why that matters. planFor lists the relationships in this order too, so the
  // plan shows what the build does.
  function relationshipsInCreateOrder(spec) {
    const relationships = ((spec && spec.relationships) || []).filter((rel) => rel && (rel.type === 'OneToMany' || rel.type === 'ManyToMany'));
    const localized = (rel) => {
      const lookupLabel = rel.type === 'OneToMany' ? lookupLabelFor(spec, rel) : null;
      return !!lookupLabel && localizedLabelLcids(lookupLabel.label).length > 0;
    };
    return [...relationships.filter(localized), ...relationships.filter((rel) => !localized(rel))];
  }

  return Object.freeze({ lookupsWithDefaultLabel, relationshipsInCreateOrder });
}

module.exports = { topoOrderEntities, entityByLogical, lookupsMadeFor, keyWaitsForLookup, relationshipRules };
