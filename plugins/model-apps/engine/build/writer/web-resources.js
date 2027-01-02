'use strict';
// The web resources phase. Moved from host/sdk-build.js unchanged.

const { odataLit } = require('../../contract/odata.js');
const { isDeclaredWebResource, webResourceReads, readWebResourceDependents, planWebResourceUpdate, applyWebResourceUpdate, settleWebResourceReceipt } = require('../../features/web-resources/web-resource-reconcile.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { createWebResourceContent } = require('../../features/web-resources/web-resource-content.js');
const { contentHashOf } = require('../../support/lazy-functions.js').lazyFunctions(() => require('../../features/web-resources/web-resource-bytes.js'));
const { lookupBinding } = require('../../contract/declared-reconcile.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { keepRowOf, updateOwnWebResource, writeOwnedWebResource } = require('./web-resource-writes.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const { isConnectionError } = require('../../transport/retry-policy.js');

// The SDK saves before calling PublishXml. The publish's own URL proves the save finished, even when the publish's outcome is unknown.
// ConnectionError carries the URL. The SDK's 412 is a VERSION_CONFLICT with "Version conflict (412) from <url>" instead.
const iconPublishFailed = (error) => Boolean(error && ((isConnectionError(error) && /\/PublishXml$/i.test(error.url))
  || (error.code === 'VERSION_CONFLICT' && /^Version conflict \(412\) from \S+\/PublishXml$/i.test(error.message))));

// The web-resources phase.
async function webResourcesPhase(callInputs, attemptState) {
  const { spec, opts, provision, ports, publish } = callInputs;
  // The spec's contentPath is confined and read through the captured files port (appSource, then readText as fs.readFileSync(file,
  // 'utf8') answers it), the two calls the library binding (host/web-resource-content.js) makes over the same Node helpers.
  const { webResourceOpts, webResourceContentState } = createWebResourceContent({ files: ports.files });
  const { sol, runner, result, featureCtx, unconfirmedWebResources, settleManagedResult } = attemptState;

  // 3b. Web resources (opt-in via spec.webResources) - JS/HTML/CSS shipped for form logic.
  //     Idempotent: an existing web resource of the same name is reused (and assumed already
  //     in the solution). Built before forms so a form event handler can bind its library.
  //     One that an earlier run of this build created or wrote and could not confirm was published (WEB_RESOURCE_UNVERIFIED,
  //     recorded in the workspace) is not reused: its content is written again by id (writeOwnedWebResource).
  //     The row's deployed (published) content is read with its id and compared with what the spec would write (webResourceContentState).
  //     Where they differ, one that a build of this app made, and that nobody changed since, is given the spec's content by its id
  //     (own-web-resource.js); any other is left as it is, and the skip line and a warning say so, and how to go on.
  //     An `external` web resource is a shared one the build reuses as it finds it, so its content is not the spec's to compare.
  {
    // What builds of this app made, with the content each was last given, in this workspace. A caller that names no environment has none to record it for.
    const written = (spec.webResources || []).length && opts.env && ports.writtenWebResources
      ? ports.writtenWebResources.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, solution: sol.uniqueName, app: appUniqueName(spec) })
      : { of: () => null, keep: () => undefined };
    for (const wr of spec.webResources || []) {
      if (isDeclaredWebResource(wr)) {
        // `web resource <name>` is the label cliApproval reads to print the approval flag (--authorize adopt:webresource:<name>).
        const wrLabel = `web resource ${wr.name}`;
        await runner.run('web-resources', `${wrLabel} (${wr.type || 'js'}) (declared)`, async () => {
          // The receipt store rides on a copy: featureCtx itself carries no `unconfirmed`. So do the web resource's own approvals
          // (--authorize adopt:/overwrite:webresource:<name>), in place of the view and chart ones: a view keyed contoso_case/script
          // and a web resource named contoso_case/script are different artifacts, and the approval of one must never write the other.
          const wrCtx = { ...featureCtx, unconfirmed: unconfirmedWebResources, authorizedAdoption: opts.authorizedWebResourceAdoption, authorizedOverwrite: opts.authorizedWebResourceOverwrite };
          // webResourceOpts throws when the spec's content cannot be read (a contentPath that is not there); the helper
          // answers a null options as unknown 'web-resource-source-unreadable' and writes nothing.
          let options = null;
          try { options = webResourceOpts(wr, opts.appDir); } catch { options = null; }
          const reads = webResourceReads(requestClientOf(provision));
          const plan = await planWebResourceUpdate({
            webResource: wr,
            options,
            reads,
            readDependents: readWebResourceDependents(requestClientOf(provision)),
            recordedId: unconfirmedWebResources.idOf(wr.name),
          }, wrCtx);
          // The same reads confirm a write the SDK could not, once its publish completed (an emptied row reads back as `content: null`).
          const r = await applyWebResourceUpdate(plan, { sdk: provision, reads }, wrCtx);
          // An adoption is asked with what it would take over: the row's id and the components the platform reports as
          // depending on it (plan.approvalFacts). Only direct, platform-tracked dependents exist there; the note says so.
          const facts = plan.approvalFacts;
          if (facts && facts.dependents) {
            const types = Object.entries(facts.dependents.byComponentType).map(([t, n]) => `${n} of component type ${t}`).join(', ');
            const said = `row ${facts.id}; ${facts.dependents.count} dependent component(s)${types ? ` (${types})` : ''}; ${facts.dependents.note}`;
            r.refused = r.refused.map((x) => (x.code === 'web-resource-adoption-not-authorized' ? { ...x, message: `${x.message} [${said}]` } : x));
          }
          // Membership, then the binding, then the halt (settleManagedResult): every row the result holds joins the solution before
          // anything is recorded; a failed add records nothing, and a result that is not clean stops the build.
          const memberIds = r.saved.concat(r.unchanged).map((s) => s.id).filter(Boolean);
          await settleManagedResult('web-resources', wrLabel, r, { componentType: COMPONENT_TYPE.webResource, memberIds });
          // Only after a clean settlement: the receipt of an unconfirmed publication is cleared, and the id is handed on.
          settleWebResourceReceipt(wrCtx, plan, r);
          for (const s of r.saved.concat(r.unchanged)) if (s.id) result.created.webResources[wr.name] = s.id;
          // One the build wrote, or that the maker approved it to take over, is this app's from now on, also when the spec stops declaring it.
          for (const s of r.saved.concat(r.unchanged.filter((u) => u.managed === true))) if (s.id) written.keep(wr.name, s.id, contentHashOf(options));
        });
        continue;
      }
      const recordedId = unconfirmedWebResources.idOf(wr.name);
      if (recordedId) {
        await runner.run('web-resources', `web resource ${wr.name} (${wr.type || 'js'}) (written again: its publication was not confirmed)`, async () => {
          const options = webResourceOpts(wr, opts.appDir);
          const id = await keepRowOf(() => writeOwnedWebResource(provision, unconfirmedWebResources, sol, options, recordedId), (row) => { result.created.webResources[wr.name] = row; });
          written.keep(wr.name, id, contentHashOf(options));
        });
        continue;
      }
      // The row as a plain read answers it (its published layer):
      //   GET /webresourceset?$select=webresourceid,content&$filter=name eq 'contoso_/scripts/form.js'&$top=1
      //   { "value": [ { "webresourceid": "...", "content": "dmFyIEZvcm0gPSB7..." } ] }
      const existing = await familiesOf(provision).records.queryRecords('webresource', { select: ['webresourceid', 'content'], filter: `name eq '${odataLit(wr.name)}'`, top: 1 });
      if (existing && existing[0] && existing[0].webresourceid) {
        result.created.webResources[wr.name] = existing[0].webresourceid;
        const compared = wr.external === true ? null : webResourceContentState(wr, opts.appDir, existing[0].content);
        if (compared && compared.state === 'differs') {
          const { judgeOwnWebResource, leftAsItIs, tablesLoading } = require('../../features/web-resources/own-web-resource.js'); // only where there is a difference to judge
          const id = existing[0].webresourceid;
          const options = webResourceOpts(wr, opts.appDir);
          const held = written.of(wr.name);
          const judged = await judgeOwnWebResource({ webResource: wr, options, id, live: existing[0].content, held, publish, reads: webResourceReads(requestClientOf(provision)) });
          let why = judged.why;
          // One the spec declared before has a binding, and a change of somebody else's is then approved as an overwrite, not as taking it over.
          const left = async () => leftAsItIs(wr.name, why, { approval: await lookupBinding(featureCtx, 'web-resource', wr.name.toLowerCase()) ? 'overwrite' : 'adopt', tables: tablesLoading(spec, wr.name) });
          if (judged.write) {
            await runner.run('web-resources', `web resource ${wr.name} (${wr.type || 'js'}) (content updated from the App Spec)`, async () => {
              const refused = await updateOwnWebResource(provision, written, sol, options, { id, content: judged.holds, sent: contentHashOf(options) });
              if (!refused) return undefined;
              why = { code: 'write-refused', message: `Dataverse refused the new content (${refused.message})` };
              return 'refused, left as it is';
            });
          } else {
            runner.skip('web-resources', `web resource ${wr.name} (exists \u2014 reuse${why ? `; ${(await left()).skip}` : ''})`);
          }
          if (why && typeof opts.warn === 'function') opts.warn((await left()).warning);
        } else if (compared && compared.state === 'unknown') {
          runner.skip('web-resources', `web resource ${wr.name} (exists \u2014 reuse; its content was not compared: ${compared.reason})`);
        } else {
          runner.skip('web-resources', `web resource ${wr.name} (exists \u2014 reuse)`);
          // It holds the spec's content, though not by the last write this workspace knows of: the maker took a change into the spec, or a build was cut off
          // after that write. What the spec said is then no loss to anybody, so a later edit of it may replace it.
          const held = compared ? written.of(wr.name) : null;
          if (held && held.id === String(existing[0].webresourceid).toLowerCase()) {
            const content = contentHashOf(webResourceOpts(wr, opts.appDir));
            if (held.content !== content) written.keep(wr.name, held.id, content);
          }
        }
        continue;
      }
      await runner.run('web-resources', `web resource ${wr.name} (${wr.type || 'js'})`, async () => {
        const options = webResourceOpts(wr, opts.appDir);
        const id = await keepRowOf(() => writeOwnedWebResource(provision, unconfirmedWebResources, sol, options), (row) => { result.created.webResources[wr.name] = row; });
        written.keep(wr.name, id, contentHashOf(options));
      });
    }
    // 3c. Table icons - set each entity's OWN icon to a declared web resource (SVG -> IconVectorName
    //     for the modern designer/nav; raster -> IconMediumName). Runs here (after web resources
    //     exist) so the referenced web resource is present + published before we point the table at
    //     it. Skipped for a table not built/reused this run, or an icon whose web resource wasn't
    //     created/reused (e.g. its phase was skipped) - with a clear message rather than a hard fail.
    const builtWrNames = new Set(Object.keys(result.created.webResources).map((n) => n.toLowerCase()));
    const savedIcons = [];
    const publishedIcons = [];
    for (const e of spec.entities || []) {
      if (!e.icon && !e.vectorIcon) continue;
      const logical = e.schemaName.toLowerCase();
      if (!result.created.entities[logical] && !result.created.entities[e.schemaName]) {
        runner.skip('web-resources', `table icon for ${logical} (table not built this run)`);
        continue;
      }
      const missing = [e.vectorIcon, e.icon].filter((n) => n && !builtWrNames.has(String(n).toLowerCase()));
      if (missing.length) {
        runner.skip('web-resources', `table icon for ${logical} (web resource ${missing.join(', ')} not built this run)`);
        continue;
      }
      // Keep the SDK's single-table publish, including on rerun: equality of saved metadata is not publication proof.
      await runner.run('web-resources', `table icon for ${logical}`, async () => {
        try {
          await provision.setEntityIcon(logical, { vector: e.vectorIcon || undefined, medium: e.icon || undefined });
        } catch (error) {
          if (iconPublishFailed(error)) savedIcons.push(logical);
          if (savedIcons.length && typeof opts.warn === 'function') {
            opts.warn(`Table icons saved: ${savedIcons.join(', ')}. Table icons confirmed published: ${publishedIcons.join(', ') || 'none'}.`);
          }
          throw error;
        }
        savedIcons.push(logical);
        publishedIcons.push(logical);
        return `${[e.vectorIcon && `vector=${e.vectorIcon}`, e.icon && `raster=${e.icon}`].filter(Boolean).join(', ')}`;
      });
    }
  }
}

module.exports = { webResourcesPhase };
