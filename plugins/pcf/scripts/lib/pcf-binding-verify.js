'use strict';

const {
  parseXml,
  childElements,
  findAll,
  attr,
  textOf,
} = require('./xml-lite.js');
const { REDACTED, namesCredential, withheldValue, markReported } = require('./pcf-credentials.js');

const WITHHELD_TEXT = Object.freeze({ type: 'text', value: REDACTED });
// What a column's logical name looks like: all lower case — letters, digits and `_`, beginning with a letter (a custom column's
// begins with its publisher's prefix and `_`).
// See: https://learn.microsoft.com/power-apps/developer/data-platform/entity-attribute-metadata ("LogicalName: All lower-case
// name. For example: accountnumber") and https://learn.microsoft.com/power-apps/developer/data-platform/customize-entity-metadata
// (the customization prefix: alphanumeric, starting with a letter, followed by an underscore).
const COLUMN_LOGICAL_NAME = /^[a-z][a-z0-9_]*$/;
// … and what a key written in lower case looks like, which such a name is not taken for: 32 or more letters and digits with no
// `_` among them and at least one digit. (A column's name of that length has its publisher's prefix and the `_` after it.)
const LOWER_CASE_KEY = /^(?=[a-z]*[0-9])[a-z0-9]{32,}$/;

const CUSTOM_CONTROL_CLASSID = '{F9A8A302-114E-466A-B582-6771B2AE0D92}';
const FORMXML_CLIENT_FACTORS = Object.freeze({ phone: '0', tablet: '1', web: '2' });
const CLIENT_BY_FACTOR = Object.freeze(Object.fromEntries(Object.entries(FORMXML_CLIENT_FACTORS).map(([name, factor]) => [factor, name])));
const ALL_FACTORS = Object.freeze(Object.values(FORMXML_CLIENT_FACTORS));

// A static parameter is a literal typed into the form designer, and a control that calls a service is often given that service's
// key this way:
//   <customControl formFactor="2" name="new_Contoso.Controls.Map">
//     <parameters><value>new_address</value><apiKey static="true" type="SingleLine.Text">c2VjcmV0a2V5</apiKey></parameters>
//   </customControl>
// The check compares such a value and never needs to show it. So what a result REPORTS is a copy in which a value held under a
// credential's name (lib/pcf-credentials.js namesCredential) reads `<redacted>`, in every form the result returns the same thing in:
//   - the cell's and the control's XML nodes (`cell.cell`, `cell.control`): an element so named loses its text, its descendants and
//     its attributes' values, an attribute so named its value — a classic control keeps its parameters there, inside the cell;
//   - each control entry's parameters, `{ static, type, value }`, and a `<data-set>`'s members: these are a second view of the same
//     XML, so they are built from the nodes AS THEY ARE REPORTED (reportedParametersElement). A parameter's `value` is the text of
//     everything under it, and built from the form's own nodes it would spell out a credential held deeper down under an ordinary
//     parameter's name. A STATIC parameter so named keeps its `static` and `type` and loses its value; a bound one's value is a
//     column's name and is shown.
// A value that carries nothing (an empty one) stays as it is: nothing was there. The check itself reads the form's own nodes
// (describeCell with no option), so it compares every value as it is.

// A node of lib/xml-lite.js as it is reported: { type: 'element', name, attrs, children, line } | { type: 'text', value }.
// An element whose NAME is a credential's is reported by that name and by whether it holds anything: its value is replaced as one
// unit, however the form spells it —
//   <apiKey>c2Vj</apiKey>   <apiKey><part>c2Vj</part></apiKey>   <credentials><item>c2Vj</item></credentials>   <password value="c2Vj" />
// — its text, its descendants and each of its attributes. An element that holds nothing stays as it is: nothing was there.
function reportedNode(node) {
  if (!node || node.type !== 'element') return node;
  if (namesCredential(node.name)) {
    const attrs = {};
    for (const [name, value] of Object.entries(node.attrs)) attrs[name] = withheldValue(value);
    return { ...node, attrs, children: holdsText(node) ? [WITHHELD_TEXT] : [] };
  }
  const attrs = {};
  for (const [name, value] of Object.entries(node.attrs)) attrs[name] = namesCredential(name) ? withheldValue(value) : value;
  return { ...node, attrs, children: node.children.map(reportedNode) };
}

// Whether an element holds a value in its text, at any depth, or in an attribute of a descendant.
function holdsText(node) {
  return node.children.some((child) => (child.type === 'text'
    ? child.value.trim() !== ''
    : Object.values(child.attrs).some((value) => String(value).trim() !== '') || holdsText(child)));
}

// A control entry's `<parameters>` as its projection is built from: each child as it is reported.
//   <parameters>
//     <value>new_rating</value>                                              a bound parameter: the column's name
//     <apiKey static="true" type="SingleLine.Text">c2Vj…</apiKey>            a static one named as a credential: its value goes
//     <options static="true" type="Multiple"><apiKey>c2Vj…</apiKey></options>   an ordinary one: what it holds is reported as nodes are
//     <apiKeys><part>c2Vj…</part></apiKeys>                                  named as a credential and holding elements: no column name
//     <data-set name="records"><apiKey>c2Vj…</apiKey>…</data-set>            a data-set: reported as any node
//   </parameters>
// A parameter's own element keeps its attributes whatever its name: `static` and `type` say what kind of parameter it is. Only a
// parameter named as a credential that is BOUND keeps its text, the name of the column it is bound to: one with no `static`
// attribute (or `static="false"`) that holds text alone, and whose text can BE a column's logical name (COLUMN_LOGICAL_NAME) and
// is not a key by its shape (`local/SignIn+9==` and 32 lower-case hex characters are no column). Anything else under a
// credential's name is taken for a literal here, though the check reads only `static="true"` as one: in structure a doubt is
// settled by withholding.
function reportedParametersElement(parametersEl) {
  if (!parametersEl) return parametersEl;
  const children = parametersEl.children.map((child) => {
    if (child.type !== 'element' || child.name === 'data-set') return reportedNode(child);
    if (namesCredential(child.name) && !isColumnReference(child)) return { ...child, children: holdsText(child) ? [WITHHELD_TEXT] : [] };
    return { ...child, children: child.children.map(reportedNode) };
  });
  return { ...parametersEl, children };
}

function isColumnReference(parameter) {
  const declared = attr(parameter, 'static');
  if ((declared !== undefined && declared !== 'false') || parameter.children.some((node) => node.type === 'element')) return false;
  const value = textOf(parameter);
  return COLUMN_LOGICAL_NAME.test(value) && !LOWER_CASE_KEY.test(value);
}

// A matched cell as a result reports it. Marked as already read by name (markReported), so that the printer reads its strings as
// text and does not take a parameter's own name — `apiKey` — for the name of the entry it would then replace whole.
function reportedCell(formRoot, cell) {
  const out = { ...cell, cell: reportedNode(cell.cell), control: reportedNode(cell.control) };
  if (cell.description) out.description = describeCell(formRoot, cell, { reported: true });
  return markReported(out);
}

function parseFormXml(formxml) {
  return parseXml(formxml);
}

function findCells(formRoot, { column, controlId } = {}) {
  return findAll(formRoot, (node) => {
    if (!node || node.name !== 'cell') return false;
    const control = firstControl(node);
    if (!control) return false;
    if (column && attr(control, 'datafieldname') !== column) return false;
    if (controlId && attr(control, 'id') !== controlId) return false;
    return !!(column || controlId);
  }).map((cell) => {
    const control = firstControl(cell);
    return { cell, control, uniqueid: attr(control, 'uniqueid') || null };
  });
}

// `reported`: the description as a result reports it (reportedParametersElement), rather than as the check reads it.
function describeCell(formRoot, cell, { reported = false } = {}) {
  const control = cell && cell.control ? cell.control : firstControl(cell && cell.name === 'cell' ? cell : null);
  const uniqueid = control ? (attr(control, 'uniqueid') || null) : null;
  const classid = control ? (attr(control, 'classid') || null) : null;
  // Designer-authored FormXML keys the sibling description by the cell control's uniqueid:
  //   <cell><control id="new_rating" classid="{F9A8...}" datafieldname="new_rating"
  //     uniqueid="{36F1...}" /></cell>
  //   <controlDescriptions>
  //     <controlDescription forControl="{36F1...}">
  //       <customControl id="{4273...}">...</customControl>
  //       <customControl formFactor="2" name="new_Contoso.Controls.StarRating">...</customControl>
  //     </controlDescription>
  //   </controlDescriptions>
  // The first customControl has `id` but no `name`; that is the fallback/replaced control, not the
  // PCF control. GUID joins compare case-insensitively because the platform round-trips that way.
  const description = uniqueid ? findDescription(formRoot, uniqueid) : null;
  const entries = description
    ? childElements(description.element, 'customControl').map((entry) => ({
      name: attr(entry, 'name'),
      id: attr(entry, 'id'),
      formFactor: attr(entry, 'formFactor'),
      parameters: parseParameters(reported ? reportedParametersElement(firstChild(entry, 'parameters')) : firstChild(entry, 'parameters')),
    }))
    : [];

  return {
    uniqueid,
    classid,
    isCustomControlCell: sameGuid(classid, CUSTOM_CONTROL_CLASSID),
    entries,
    forControlExact: !!(description && description.exact),
  };
}

function verifyBinding(formxml, expected) {
  const expect = expected || {};
  const kind = expect.kind || 'field';
  const formRoot = parseFormXml(formxml);
  const cells = findCells(formRoot, { column: expect.column, controlId: expect.controlId });
  const issues = [];

  if (cells.length === 0) {
    issues.push(finding('PCF_BIND_NO_CELL', 'error', 'No form cell matched the requested column or control id.'));
    return result(false, 'not-bound', cells, issues, formRoot);
  }
  if (cells.length > 1) {
    issues.push(finding('PCF_BIND_MULTIPLE_CELLS', 'error', 'More than one form cell matched the requested target; specify --control-id to disambiguate.'));
    return result(false, 'ambiguous', cells, issues, formRoot);
  }

  const described = describeCell(formRoot, cells[0]);
  const outCells = [{ ...cells[0], description: described }];

  if (kind === 'dataset-subgrid' || kind === 'grid-customizer') {
    issues.push(finding(
      'PCF_BIND_KIND_NOT_VERIFIED',
      'info',
      `${kind} bindings need a real designer-produced fixture before this verifier can prove their configuration.`,
    ));
    return result(false, 'configuration-not-verified', outCells, issues, formRoot);
  }

  if (!described.isCustomControlCell) {
    issues.push(finding('PCF_BIND_NOT_CUSTOM', 'error', 'The matched cell is not marked as a custom-control cell.'));
  }
  if (!described.uniqueid) {
    issues.push(finding('PCF_BIND_NO_UNIQUEID', 'error', 'The matched cell has no uniqueid, so no controlDescription can be joined to it.'));
  }
  if (described.entries.length === 0) {
    issues.push(finding('PCF_BIND_NO_DESCRIPTION', 'error', 'No controlDescription matched the cell uniqueid.'));
  }
  if (described.entries.length > 0 && !described.forControlExact) {
    issues.push(finding('PCF_BIND_FORCONTROL_CASE', 'info', 'The controlDescription forControl matched the cell uniqueid only case-insensitively.'));
  }

  const controlEntries = described.entries.filter((entry) => entry.name === expect.controlName);
  const entriesByFactor = new Map(controlEntries.map((entry) => [entry.formFactor, entry]));
  const declaredFactors = new Set(described.entries.map((entry) => entry.formFactor).filter(Boolean));
  if (described.entries.length > 0) {
    const fallback = described.entries.some((entry) => entry.id && !entry.name);
    if (!fallback) {
      issues.push(finding('PCF_BIND_NO_FALLBACK', 'warning', 'The controlDescription has no fallback customControl entry with id and no name.'));
    }

    for (const factor of ALL_FACTORS) {
      // Dataverse's completeness rule is about declaring a customControl entry for each formFactor,
      // not about every factor using the requested PCF. A normal maker choice is web = PCF while
      // phone/tablet stay on the default control; identity is checked only for requested clients.
      if (!declaredFactors.has(factor)) {
        issues.push(finding(
          'PCF_BIND_FACTOR_UNDECLARED',
          'error',
          `The binding does not declare formFactor="${factor}" (${CLIENT_BY_FACTOR[factor]}). Dataverse rejects incomplete factor declarations.`,
        ));
      }
    }
  }

  const clientSelection = normalizeClients(expect.clients);
  const clients = clientSelection.clients;
  if (clientSelection.emptyExplicit) {
    issues.push(finding('PCF_BIND_CLIENTS_EMPTY', 'error', 'The requested client list is empty after trimming, so binding evidence cannot prove the requested control.'));
  }
  if (described.entries.length > 0) {
    for (const client of clients) {
      const factor = FORMXML_CLIENT_FACTORS[client];
      const entry = entriesByFactor.get(factor);
      if (!entry) {
        issues.push(finding('PCF_BIND_CLIENT_MISSING', 'error', `The requested ${client} client does not use ${expect.controlName}.`));
      }
    }
  }

  for (const entry of controlEntries) {
    for (const [name, actual] of Object.entries(entry.parameters)) {
      if (actual && actual.static && !actual.type) {
        issues.push(finding('PCF_BIND_STATIC_NO_TYPE', 'error', `Static parameter '${name}' is missing its Dataverse type.`));
      }
    }
  }

  const parameterExpectations = expect.parameters || {};
  for (const client of clients) {
    const entry = entriesByFactor.get(FORMXML_CLIENT_FACTORS[client]);
    if (!entry) continue;
    compareParameters(entry, parameterExpectations, issues);
  }

  const hasError = issues.some((issue) => issue.level === 'error');
  if (hasError) return result(false, described.entries.length ? 'error' : 'not-bound', outCells, dedupeIssues(issues), formRoot);
  return result(true, 'bound', outCells, dedupeIssues(issues), formRoot);
}

function compareParameters(entry, expected, issues) {
  for (const [name, wanted] of Object.entries(expected)) {
    const actual = entry.parameters[name];
    if (!actual) {
      issues.push(finding('PCF_BIND_PARAM_MISSING', 'error', `Parameter '${name}' is missing for formFactor="${entry.formFactor}".`));
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(wanted, 'column')) {
      if (actual.static || actual.value !== wanted.column) {
        issues.push(finding('PCF_BIND_PARAM_MISMATCH', 'error', `Parameter '${name}' is not bound to column '${wanted.column}' for formFactor="${entry.formFactor}".`));
      }
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(wanted, 'static')) {
      if (!actual.static || actual.value !== String(wanted.static) || (wanted.type && actual.type !== wanted.type)) {
        issues.push(finding('PCF_BIND_PARAM_MISMATCH', 'error', `Parameter '${name}' does not match the expected static value for formFactor="${entry.formFactor}".`));
      }
    }
  }
}

function parseParameters(parametersEl) {
  const parameters = {};
  if (!parametersEl) return parameters;

  for (const child of childElements(parametersEl)) {
    if (child.name === 'data-set') {
      const datasets = parameters['data-set'] || [];
      datasets.push(parseDataSet(child));
      parameters['data-set'] = datasets;
      continue;
    }
    parameters[child.name] = {
      static: attr(child, 'static') === 'true',
      type: attr(child, 'type'),
      value: textOf(child),
    };
  }
  return parameters;
}

function parseDataSet(dataSetEl) {
  // Dataset parameters are nested, unlike field parameters:
  //   <parameters>
  //     <data-set name="records">
  //       <property-set name="email"><column>emailaddress1</column></property-set>
  //     </data-set>
  //   </parameters>
  // Preserve that shape so a future real dataset fixture can be verified without changing callers.
  const dataSet = { name: attr(dataSetEl, 'name') };
  for (const child of childElements(dataSetEl)) {
    if (child.name === 'property-set') {
      const propertySets = dataSet['property-set'] || [];
      propertySets.push(parsePropertySet(child));
      dataSet['property-set'] = propertySets;
    } else {
      dataSet[child.name] = textOf(child);
    }
  }
  return dataSet;
}

function parsePropertySet(propertySetEl) {
  const propertySet = { name: attr(propertySetEl, 'name') };
  for (const child of childElements(propertySetEl)) {
    propertySet[child.name] = textOf(child);
  }
  return propertySet;
}

function findDescription(formRoot, uniqueid) {
  const descriptions = findAll(formRoot, (node) => node.name === 'controlDescription');
  let insensitive = null;
  for (const description of descriptions) {
    const forControl = attr(description, 'forControl');
    if (forControl === uniqueid) return { element: description, exact: true };
    if (!insensitive && sameGuid(forControl, uniqueid)) insensitive = { element: description, exact: false };
  }
  return insensitive;
}

function firstControl(cell) {
  if (!cell) return null;
  return childElements(cell, 'control')[0] || null;
}

function firstChild(el, name) {
  return childElements(el, name)[0] || null;
}

function normalizeClients(clients) {
  if (!Array.isArray(clients)) return { clients: ['web'], emptyExplicit: false };
  const normalized = [...new Set(clients.map((client) => String(client).trim()).filter(Boolean))];
  return { clients: normalized.length ? normalized : ['web'], emptyExplicit: normalized.length === 0 };
}

function sameGuid(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

function finding(code, level, message) {
  return { code, level, message };
}

function dedupeIssues(issues) {
  const seen = new Set();
  const out = [];
  for (const issue of issues) {
    const key = `${issue.code}\0${issue.level}\0${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

function result(ok, status, cells, issues, formRoot) {
  return { ok, status, cells: cells.map((cell) => reportedCell(formRoot, cell)), issues };
}

module.exports = {
  CUSTOM_CONTROL_CLASSID,
  FORMXML_CLIENT_FACTORS,
  parseFormXml,
  findCells,
  describeCell,
  verifyBinding,
};
