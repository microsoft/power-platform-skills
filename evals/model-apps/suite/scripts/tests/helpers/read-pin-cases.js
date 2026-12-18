'use strict';
// The cases read-scripts-pinned.test.js runs beyond the output goldens' own (helpers/cli-cases-env-*.js): answers the goldens'
// fakes were never asked to give — a read that succeeds, an empty answer, a second page — so the pins hold what each read script
// sends and prints when the environment answers, not only when it refuses.
const { ENV, dv, ok } = require('./cli-cases-env-reads.js');

const TICKET = {
  LogicalName: 'cr_ticket', SchemaName: 'cr_Ticket', EntitySetName: 'cr_tickets', IsCustomEntity: true,
  PrimaryNameAttribute: 'cr_name', PrimaryIdAttribute: 'cr_ticketid', PrimaryImageAttribute: null,
  DisplayName: { UserLocalizedLabel: { Label: 'Ticket' } }, Description: { UserLocalizedLabel: null },
  Attributes: [
    { LogicalName: 'cr_ticketid', AttributeType: 'Uniqueidentifier', AttributeTypeName: { Value: 'UniqueidentifierType' }, DisplayName: { UserLocalizedLabel: { Label: 'Ticket' } }, IsCustomAttribute: true, IsValidForRead: true, IsValidForUpdate: false, AttributeOf: null, IsSecured: false },
    { LogicalName: 'cr_name', AttributeType: 'String', AttributeTypeName: { Value: 'StringType' }, DisplayName: { UserLocalizedLabel: { Label: 'Name' } }, IsCustomAttribute: true, IsValidForRead: true, IsValidForUpdate: true, AttributeOf: null, IsSecured: false },
    { LogicalName: 'cr_customer', AttributeType: 'Customer', AttributeTypeName: { Value: 'CustomerType' }, DisplayName: { UserLocalizedLabel: { Label: 'Customer' } }, IsCustomAttribute: true, IsValidForRead: true, IsValidForUpdate: true, AttributeOf: null, IsSecured: false },
  ],
};
const LOOKUP_TARGETS = { value: [{ LogicalName: 'cr_customer', Targets: ['account', 'contact'] }] };
const relationship = (schema, target) => ({ SchemaName: schema, ReferencingAttribute: 'cr_customer', ReferencedEntity: target, ReferencedAttribute: `${target}id`, ReferencingEntityNavigationPropertyName: `cr_customer_${target}` });
// The relationship reads page: the first page names a second one at a path of its own, because the fake matches a rule by path alone.
const NEXT = `${ENV}/api/data/v9.0/EntityDefinitions(LogicalName='cr_ticket')/ManyToOneRelationshipsNext?$skiptoken=2`;
const SETTING = ok('RetrieveSetting', { SettingDetail: { SettingName: 'x', Value: '1', DataType: 1 } });
const lookupArgv = ['--env', ENV, '--tables', 'cr_ticket'];

function extraReadPinCases() {
  return [
    dv('get-lookup-metadata.js', 'fake/table-read', lookupArgv, [
      ok('LookupAttributeMetadata', LOOKUP_TARGETS),
      ok('ManyToOneRelationshipsNext', { value: [relationship('cr_ticket_customer_contact', 'contact')] }),
      ok('ManyToOneRelationships', { value: [relationship('cr_ticket_customer_account', 'account')], '@odata.nextLink': NEXT }),
      ok("EntityDefinitions(LogicalName='cr_ticket')", TICKET),
    ]),
    dv('get-lookup-metadata.js', 'fake/table-no-relationships', lookupArgv, [
      ok('LookupAttributeMetadata', LOOKUP_TARGETS),
      ok('ManyToOneRelationships', { value: [] }),
      ok("EntityDefinitions(LogicalName='cr_ticket')", TICKET),
    ]),
    dv('list-command-states.js', 'fake/no-app', ['--env', ENV, '--app', 'contoso_app'], [ok('appmodules', { value: [] })]),
    dv('ai-preflight.js', 'fake/settings', ['--env', ENV], [SETTING]),
    // An app the environment does not have: each effective value is then unknown, and a warning says so.
    dv('ai-preflight.js', 'fake/settings-unknown-app', ['--env', ENV, '--app', 'contoso_app'], [SETTING, ok('appmodules', { value: [] })]),
  ];
}

module.exports = { extraReadPinCases, ENV, dv, ok };
