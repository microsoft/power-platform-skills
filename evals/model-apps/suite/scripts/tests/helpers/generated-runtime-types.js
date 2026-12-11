'use strict';
// The RuntimeTypes text the bundled SDK generates for a page, as `genpage.js types` writes it, made offline: the SDK reads each table's metadata over
// its HttpClient, which answers here as the platform would for a custom table with only an id and a name column, so the generator itself runs and
// nothing leaves the process. What the types say of a page — its `PageInput`, its `UxAgentDataApi` — is then the SDK's own, not a copy of it.
// The reads it answers (URL decoded), each for `<t>` a table asked for:
//   EntityDefinitions(LogicalName='<t>')?$select=LogicalName,…&$expand=Attributes($select=LogicalName,…)   the table and its columns
//   EntityDefinitions(LogicalName='<t>')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength
//   EntityDefinitions(LogicalName='<t>')/Attributes/Microsoft.Dynamics.CRM.<Picklist|Lookup|Boolean|…>AttributeMetadata?…   none of that type
//   EntityDefinitions(LogicalName='<t>')/<OneToMany|ManyToOne|ManyToMany>Relationships?…                    none
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api
// (The SDK of the previous major version read the metadata through a facade member a test could replace; the current one reads it inside the
// generator, so the transport is the seam.)
const { makeTempDir } = require('./temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

const label = (text) => ({ LocalizedLabels: [{ Label: text, LanguageCode: 1033 }], UserLocalizedLabel: { Label: text, LanguageCode: 1033 } });
const column = (logicalName, attributeType, display) => ({
  LogicalName: logicalName, DisplayName: label(display), Description: label(''), AttributeType: attributeType, AttributeTypeName: { Value: `${attributeType}Type` },
  IsCustomAttribute: attributeType === 'String', IsValidForUpdate: attributeType === 'String', IsValidForRead: true, AttributeOf: null, IsSecured: false,
});

function metadataAnswer(url) {
  const decoded = decodeURIComponent(url);
  const table = /EntityDefinitions\(LogicalName='([^']+)'\)(\/[^?]*)?\?/.exec(decoded);
  if (!table) return null;
  const [, logical, below] = table;
  const ok = (body) => ({ status: 200, headers: {}, body });
  if (!below) {
    return ok({
      LogicalName: logical, SchemaName: logical, DisplayName: label('Item'), Description: label(''), EntitySetName: `${logical}s`, IsCustomEntity: true,
      PrimaryNameAttribute: 'contoso_name', PrimaryIdAttribute: `${logical}id`, PrimaryImageAttribute: null,
      Attributes: [column(`${logical}id`, 'Uniqueidentifier', 'Item'), column('contoso_name', 'String', 'Name')],
    });
  }
  if (below === '/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata') return ok({ value: [{ LogicalName: 'contoso_name', MaxLength: 100 }] });
  if (/^\/Attributes\/Microsoft\.Dynamics\.CRM\.\w+AttributeMetadata$|^\/(OneToMany|ManyToOne|ManyToMany)Relationships$/.test(below)) return ok({ value: [] });
  return null;
}

async function generatedRuntimeTypes(tables = ['contoso_item'], { prefix = 'runtime-types-' } = {}) {
  const unknown = { status: 404, headers: {}, body: null };
  const sdk = createMakerSdk({
    workspaceStorage: createNodeWorkspaceStorage(makeTempDir(prefix)),
    instanceUrl: 'https://contoso.crm.dynamics.com',
    httpClient: { get: async (url) => metadataAnswer(url) || unknown, post: async () => unknown },
  });
  return sdk.generateGenPageRuntimeTypes(tables);
}

module.exports = { generatedRuntimeTypes };