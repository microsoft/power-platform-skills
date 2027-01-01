'use strict';
// The texts of views, forms and the app that exist already, in an organization of several languages (features/stored-texts.js has what such a text is, and why a
// plain write of it is wrong there). Loaded at the first description of an existing view or form (run-form-reconcile.js), and for an app that exists
// (app-header.js). Of a run it reads the SDK that writes and two of its options: `provisionedLanguages` and `warn`.
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const { formDescriptionChange, plainText } = require('./view-defs.js');

/** @returns {{ textsFor: Function, sayKept: Function, describeForm: Function, describeView: Function, settleApp: Function }} */
function storedTextsOf(run) {
  const { opts, provision } = run;
  const warn = (text) => { if (typeof opts.warn === 'function') opts.warn(text); };
  const again = (type, id) => familiesOf(provision).session.fetchArtifact(type, id, { overwrite: true });

  let writer;
  // The run's text writer, or null where the text goes with the push as it always did: the spec states none, or one language is installed.
  const textsFor = (text) => {
    if (plainText(text) === '') return null;
    writer = writer || require('../../features/stored-texts.js').createTextWriter({ holder: provision, languageCode: provision.languageCode, provisionedLanguages: opts.provisionedLanguages, warn: opts.warn });
    return writer;
  };

  const sayKept = (def, kept) => {
    warn(`form ${def.name}: its description in the environment ${kept}, so it was left as it is. To keep it, put it in the spec; to have the spec's, type that in Power Apps.`);
  };

  // A form's description after its push, by the rule of formDescriptionChange. Answers the text last applied to it, as the build records it.
  const describeForm = async (texts, formId, def, applied) => {
    const change = await texts.settle('form', formId, 'description', `form ${def.name}`, (live) => formDescriptionChange(def, live, applied));
    if (change.kept) sayKept(def, change.kept);
    const text = change.write || change.confirmed;
    // What was written goes live with the table only once the form's layout is sent after it. Also for a text that is there already and that no finished build
    // recorded: a build that stopped between the two left it saved and not live.
    if (!text || (!change.write && plainText(applied) === plainText(text))) return applied;
    const sent = await texts.resend(formId);
    if (!sent) warn(`form ${def.name}: its description is saved, and somebody saved the form at the same moment, so it may not be live yet. Run the build again to publish it.`);
    // The copy holds the description, and the version, from before.
    await again('form', formId);
    return sent ? text : applied;
  };

  const describeView = async (texts, viewId, def) => {
    const wanted = def.description.trim();
    const { write } = await texts.settle('view', viewId, 'description', `view ${def.name}`, (live) => (plainText(live) === plainText(wanted) ? {} : { write: wanted }));
    if (write) await again('view', viewId);
  };

  // The app's name and description, after its push and before the publish its step makes, which carries both. A text that is there already needs no publish of its
  // own: every build that pushes an app that exists publishes it. Nor is the copy fetched here: after that publish it holds the saved text.
  const settleApp = async (texts, appId, app) => {
    for (const attribute of ['name', 'description']) {
      const wanted = app[attribute];
      if (typeof wanted !== 'string' || plainText(wanted) === '') continue;
      await texts.settle('app', appId, attribute, `app ${app.name}`, (live) => (plainText(live) === plainText(wanted) ? {} : { write: wanted }));
    }
  };

  return { textsFor, sayKept, describeForm, describeView, settleApp };
}

module.exports = { storedTextsOf };
