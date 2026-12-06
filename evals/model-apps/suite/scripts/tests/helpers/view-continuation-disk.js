'use strict';
// The workspace fixture of engine/tests/helpers/view-continuation-vectors.js over the disk, for the Node route: each scenario gets a
// fresh folder under the OS temp folder (removed by `cleanup`), its records planted and listed with node:fs, and another build's lease
// taken through the snapshot store's own lease, as a second build takes it.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RECORD = /^ordinary-view-create\..*\.json$/;

function diskFixtures() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'view-continuation-'));
  let n = 0;
  const fixtureFor = () => {
    const dir = path.join(base, `ws${(n += 1)}`);
    let lease = null;
    const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
    return {
      dir,
      plant: (file, text) => write(path.join(dir, file), text),
      putDraft: (id) => write(path.join(dir, 'views', `${id}.json`), '{}'),
      holdLease: (file) => {
        const { acquireLease } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
        fs.mkdirSync(dir, { recursive: true });
        lease = acquireLease(dir, { file: `${file}.lock` });
        if (!lease.ok) throw new Error(`the lease was not taken: ${lease.reason}`);
      },
      releaseLease: () => { require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js').releaseLease(lease); lease = null; },
      records: () => {
        let names;
        try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
        return names.filter((name) => RECORD.test(name)).sort().map((file) => ({ file, text: fs.readFileSync(path.join(dir, file), 'utf8') }));
      },
    };
  };
  return { fixtureFor, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

module.exports = { diskFixtures };
