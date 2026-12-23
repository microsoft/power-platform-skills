'use strict';
// The genpage commands and the detach advice the pages phase words its halts and report with. Moved from pages.js unchanged: the
// pages phase and the parts of it cut into their own modules all name them.

const { FORM_GUID_RE } = require('../../contract/app-spec.js');

// The commands the build's messages give for a page, as scripts/genpage.js takes them (`node scripts/...` from the plugin's folder, as the other commands the build names are written). Each takes the environment
// the build runs in. `app` is { id, note } for a verb that takes `--app-id` (and nothing for one that does not): the id when it is a GUID - the verb refuses anything else - and otherwise `<note>`, in angle
// brackets, which still says whose id goes there.
function genpageCommand(verb, { env, pageId, app, flags = '' }) {
  const appPart = app === undefined ? '' : ` --app-id ${FORM_GUID_RE.test(String(app.id || '')) ? String(app.id).toLowerCase() : `<${app.note}>`}`;
  return `node scripts/genpage.js ${verb} --env ${env || '<envUrl>'}${appPart} --page-id ${pageId}${flags}`;
}

// What to do about a page another app also holds, in the words of the halts and the report of the pages phase: take it out of that app's navigation (`genpage.js remove-from-app` also publishes that app, which publishes
// everything that app has saved, so the user is asked first), or detach it in Maker, or give this app a page of its own. `commands` are the lines `genpageCommand` made, one per app that holds the page.
const detachAdvice = (commands) => `Detach it from the other app \u2014 ask the user first, since this changes another app: ${commands.join('; ')} (each takes the page out of that app's navigation and publishes that app, which publishes everything that app has saved; the page itself stays) \u2014 or detach it in Maker, or give this app its own page.`;

module.exports = { genpageCommand, detachAdvice };
