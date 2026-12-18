'use strict';
// The app theme seeded into a fake lifecycle organisation (fake-lifecycle-org.js) whose kitchen-sink app is built, as the theme family of
// replay-lifecycle.js records it and as the read-closure driver reads it. Kept apart from replay-lifecycle.js because that module installs
// the replay's process-wide determinism (replay-determinism.js) when it loads, which a process that replays nothing must not get.
const THEME_IDS = {
  themeDefinition: '44444444-0000-4000-8000-0000000000a1',
  headerDefinition: '44444444-0000-4000-8000-0000000000a2',
  theme: '44444444-0000-4000-8000-0000000000b1',
  logoTheme: '44444444-0000-4000-8000-0000000000b2',
  logo: '44444444-0000-4000-8000-0000000000b3',
  row: '44444444-0000-4000-8000-0000000000c1',
};
const THEME_NAME = 'contoso_/apptheme/0123456789abcdef.xml';
const LOGO_THEME_NAME = 'contoso_/apptheme/fedcba9876543210.xml';
const LOGO_NAME = 'contoso_/images/logo.svg';
// The theme web resource as the SDK's setAppTheme writes it (the probe of app-theme-server.js shows the same shape).
const THEME_XML = '<CustomTheme basePaletteColor="#0F6CBD"><AppHeaderColors background="#112233" foreground="#FFFFFF" /></CustomTheme>';
const LOGO_THEME_XML = `<CustomTheme basePaletteColor="#0F6CBD" logoWebResource="${LOGO_NAME}" logoTooltip="Contoso"><AppHeaderColors background="#112233" foreground="#FFFFFF" /></CustomTheme>`;
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');
// The definitions read the capture pages through (AppThemeApi in the SDK), and only it: the download's other settingdefinitions read
// asks for other settings.
const THEME_DEFINITIONS_READ = (where) => where.startsWith('/settingdefinitions?') && where.includes("'CustomThemeDefinition'");

function seedAppTheme(org) {
  const app = org.find('appmodules', (row) => row.uniquename === 'contoso_kitchensink')[0];
  if (!app) throw new Error('seedAppTheme: the kitchen-sink app is not built');
  // Both theme settings hold text (SettingDataType String, 1); with nothing set the platform resolves the "no theme" sentinel `""`.
  // https://learn.microsoft.com/en-us/power-apps/maker/model-driven-apps/modern-theme-overrides
  for (const [id, name] of [[THEME_IDS.themeDefinition, 'CustomThemeDefinition'], [THEME_IDS.headerDefinition, 'OverrideAppHeaderColor']]) {
    org.seedRow('settingdefinitions', { settingdefinitionid: id, uniquename: name, displayname: name, datatype: 1, defaultvalue: '""', isoverridable: true, overridablelevel: 0 });
  }
  org.seedRow('webresourceset', { webresourceid: THEME_IDS.theme, name: THEME_NAME, displayname: 'App theme', webresourcetype: 4, content: base64(THEME_XML), ismanaged: false });
  org.seedRow('webresourceset', { webresourceid: THEME_IDS.logoTheme, name: LOGO_THEME_NAME, displayname: 'App theme', webresourcetype: 4, content: base64(LOGO_THEME_XML), ismanaged: false });
  org.seedRow('webresourceset', { webresourceid: THEME_IDS.logo, name: LOGO_NAME, displayname: 'Logo', webresourcetype: 11, content: base64('<svg xmlns="http://www.w3.org/2000/svg"/>'), ismanaged: false });
  org.seedRow('appsettings', { appsettingid: THEME_IDS.row, _parentappmoduleid_value: app.appmoduleid, _settingdefinitionid_value: THEME_IDS.themeDefinition, value: THEME_NAME, componentstate: 0, uniquename: 'contoso_kitchensink_CustomThemeDefinition' }, { published: true });
}
// The app's theme row names the theme that names the logo, saved and published, as an app publish leaves it.
function pointThemeAtLogo(org) {
  const row = org.rowsOf('appsettings').get(THEME_IDS.row);
  row.data.value = LOGO_THEME_NAME;
  row.published.value = LOGO_THEME_NAME;
}

module.exports = { seedAppTheme, pointThemeAtLogo, THEME_DEFINITIONS_READ, THEME_IDS, THEME_NAME, LOGO_THEME_NAME, LOGO_NAME };
