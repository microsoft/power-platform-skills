'use strict'; // @test area=download layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The goldens the move onto the newer SDK bundle changed are held to the goldens they were before it, not to themselves: each earlier
// golden is pinned below by the sha256 of its canonical text (helpers/golden-lineage.js canonical), and today's golden must walk back
// through the named differences (helpers/golden-lineage.js says each in plain words) to exactly that text, and forward again to exactly
// itself. A difference the list does not name, in either direction, fails. The earlier goldens are the files at EARLIER in this
// repository's history; `git show EARLIER:<path>`, parsed and written as canonical text, gives each pinned hash.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../helpers/golden-lineage.js');
// Not helpers/download-oracle.js: loading it seeds node:crypto's randomUUID for the whole process, which this file has no need for.
const { recordingsDir } = require('../helpers/recordings-dir.js');

const DOWNLOAD_DIR = recordingsDir('download-oracle');
const goldenFile = (name) => path.join(DOWNLOAD_DIR, `${name}.json`);
const EARLIER = 'bde4c133f';
const TEARDOWN_DIR = path.join(SORTED_TESTS_DIR, 'golden', 'teardown-plan-oracle');
const OLDER_FILE = path.join(SORTED_TESTS_DIR, 'golden', 'older-read', 'download-theme-route.json');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// Every download golden (download-oracle.test.js), as it was at EARLIER.
const DOWNLOAD = {
  'bare': 'c1520bbd768c4691cc2639ccb88ed62f5cf7805e836cf006615b3ceb31449013',
  'bare-theme': 'd992ef95b2f251a756a24a51cf3cc7750c975b883d28c8f94319f42d2185e14b',
  'earlier-hardlink-language': 'f4e55433291e353e38e36953aebe49ecb106f760b9917d50319394e2eb05492c',
  'earlier-hardlink-mainForms': '20731f91c3a380d0bc7695d2438d4c492659ca26031bf491e193b58f9a751fd2',
  'earlier-hardlink-no-language': 'fa0271f31b90754d8363ed41e3c15d45dee79fcdf628afa5d4746ea352e3493e',
  'earlier-hardlink-tables': '3dd8796d50017e1730b53179031a204f33959a7756ddd9b3001633138a2f7644',
  'earlier-hardlink-theme': 'f906371f834eda905e4ed323ecd4e7b438cf62110cee26d6f6813d0e1e4a5869',
  'earlier-ordinary-language': '59947022fed1f11d0fffa96b77d736aaa08bbcd766afea130638c1497026e088',
  'earlier-ordinary-mainForms': '63de8a56350d18a83e26d7c506d456d85d839840b287ec0b27e6b5619e51110f',
  'earlier-ordinary-no-language': '045dce64803ab8352071d4e3821c2ed6a13b7317b40af1820ce1c8628ed89466',
  'earlier-ordinary-tables': '4925b39a64c5f729e164efe761766f8ec757bd0dcc2475972952382374aeb706',
  'earlier-ordinary-theme': 'b032744c3c1c046b467c82395d6e3e28ca89bf813676eaff1636e2603330ff8d',
  'earlier-symlink-language': 'c1555c3ba4fe57d7432d4ef8d900ff7b26f64a8bb11bb67d6f004b11b66ed4af',
  'earlier-symlink-mainForms': '4643c6af03ac83c60e77f0bc479dd8602c9544a71ab423db7c8ba8f10eb1f2bf',
  'earlier-symlink-no-language': '82d9f912c80081482d2707603d77ed949756e9cfacd404796b9041ecbcf463a4',
  'earlier-symlink-tables': '8d18655edc74a0a4c4fb2cda36fde781a3398f48d820b94e3242f52cfcab15c8',
  'earlier-symlink-theme': '9e7e6d663e5806921049c177f0a6d4a6fc7d6a0e6344a3fb8b111f09bfdd0b5b',
  'forms': '93243ae1d2dfc9f9b34c15c8d7457200b88181fb0c9b8d837f15458a01fee608',
  'kitchen': 'b981ed16fe988779e5c7336ca4f89eadf5ba1904fac00a1708565165353674b2',
  'kitchen-lossy': '8e1893ec45bc17ea88d1339943e1459d2f7c9c73c2dcec4873de8f31491f0932',
  'managed-bpf': '70b5c9bba96c5e1fa91b64e4e9873bec97f1fdf1bc3096a537493ad5126b5f26',
  'managed-configuration': '1eca8047387a6c48a2858902d9691f3fd555f56877223e9965c9bc0ab6107ba1',
  'managed-custom-api': 'a0534e3a6a408dea4dcd27bbe41e52bb5c126e015344d435edfc0d827f738267',
  'managed-dashboard': 'be5a94752da2fc63747fca6d71a8e630e10190f4aacd16b13e72ee08b24aeac4',
  'managed-flag-alone': '25c87885bf7ef35212ed4987cda6e9091e58bd1dc146130f4ba641def9b095b8',
  'managed-form': '56c2b6b6b306926af48de6680ed934f3aa74511a7015d58a4c49cdba1d2060f6',
  'managed-fragments': '19d60b5b5de81b1f67fe9c8dfd18954b4b64c4322961ab64767a5182be8fb6ff',
  'managed-persona': 'b925f6ebe90e43ce86c6997f139101562e7d08f54e6122551103b67eb1ef29d3',
  'managed-persona-refused': 'a7d6a095a89f1440aa236e6e6418f4a493e67df55f3cd5216a6e0603f8ad0721',
  'managed-rule': '5b8cfb4e4ed1a278a92ed47cd7630b60cec36f11bf8b67b52795eb19a45e0d8d',
  'managed-stale-form': '6f5c0ebcfc3ee5eff26c097f723cf7836fd1a5b84059f56b7bd3caf59a380b28',
  'managed-stale-view': '5e94bdac5d0aa0d080964894ec30a10b9befd3e3ce8d6425599d73001bbafeb1',
  'managed-store-changed': '130cc3bfefa67fba8ab1c492cfce0dc0c1a6425165c56d839958d7e03ce64175',
  'managed-unusable': 'a075f594090f23d50cbd6f3e27a4785d0f20805aa2d762d28a732d49eb749045',
  'managed-views-charts': 'a60b7cc9d703719728709691cbf70a620aef56245d7476ea2be1694c3c465388',
  'plain': '1d5e29abd80ee0705cd8fd78fbe0daaf7dc0181ff7593c46d8d83ef2a056d7f1',
  'provenance-denied-pageless': '979768912c838b1a8fb1a17b725455afeff0a89f63e5fb6150fec1f3ba054ea2',
  'provenance-invalid-json-pageless': 'a186a1951adc1a2ed931db931b58fea19cec6bcc9923072813234493c35b5ad9',
  'provenance-missing': 'be5e9f699a4a7f0c9a1b6da05b1c24a79480bae40700c2d80bf54ee31f1f82d3',
  'provenance-missing-lexer-alone': 'bcb171d9b0c7f85d6f95b48e0e6face34a2d1d1c744e62331feb53f159ccd106',
  'provenance-missing-pageless': 'f50c376d30538132d3477bf01d18e2bafddfa0047544da9447ade2da77ee33ad',
  'provenance-no-minified-pageless': '025e093c2c834973f6fa05963b6d2fb978b6fb7365f56d33f10b55449e197fe4',
  'theme': '89b49537fe30e6f5e14eb89c2ab1c162ebdfef98a129dd6f38a03410876e052c',
  'theme-cross': '0f7433d17272fcbd88dcac5a56cedef1aa759e6fd6a3c3b86937b1340498f91e',
  'theme-cross-lossy': '612c8eae2b06c350d5068ebac5bda14272dee42f196c0502be6b453669ffc013',
  'theme-failed-page': '96847f17c64c2cdaccac96dd301894f29fdfc8f88935977d8c8decd60fac2a6a',
  'theme-failed-page-lossy': 'd073b1c3a038bb304d1e6eb29f31a780ab865b29a9e7d807e7882cb981c55715',
  'theme-logo': '20277bba3cf6b22a67f2f3cb46ab998c9288ae6d87c295ecdbbc0dbeb443f3f9',
  'theme-off': 'a40f6a442892619ce7f985146b6c4610761bd51c68c0b83642032e3c3fb30614',
  'theme-paged': 'b31a5bc45fa2ddbb9712e7d6bea41737e4430163f36b3034722f675d1a62ca3c',
  'version-9oops': 'fd66e82756fa22e6b5b7aff54d58da50f4289856deb537b38f56691a9a5b7a83',
  'version-9oops-bare': '6a0637c598f6bbcdfdcda47ffe3a113572f09fe9750066aee129e58696726852',
  'version-9oops-earlier-above': '449af7a33a4733c7c14a433983bbb76ddae207fda2a7883adf3662472d44c005',
  'version-9oops-earlier-below': '44183148bdaead53c73dcc7102f1ee97070b7c26abcb1415ef4ec4a1a9ccd8b7',
  'version-empty': '65d282999b0a3bc9019cc6f9d34b3b9be5f2f4109303a14b6457b27d8fb6f1c1',
  'version-empty-bare': '313fc1b02ac4675b440c8b7620581641d0cb3b6677e37c78e425693460386199',
  'version-empty-earlier-above': 'bb75fa319b1dd671a27eb8334abec04d25cc348b30f3ad9edafedcbce9f26be8',
  'version-empty-earlier-below': 'd2e57c8349d1e49fb2e7a571e420180c81396fd969143e7118293424cab42608',
  'version-huge-first': '21a709b4f9c99e44d4ad3e6e5b6385fd379ae015192ac1a77f9dd7cfba47bd14',
  'version-huge-first-bare': '111df32809d22b587d880bb9bc1cb08daf86197d4033b92786d6c844dc146be3',
  'version-huge-second': 'da1409211dcb76e98fbffd10ae4a60bff9df52222ff754edd75116acbac8b81e',
  'version-huge-second-bare': '4dccee2af47b11f4b04d890f446b8a8c348b3bb49211c327d1757880a441ddcb',
  'version-not-a-version': 'b3f3e86f6966e9c4ce753eccfeb91e512527e73d3aaa0a51590f0844cc766854',
  'version-not-a-version-bare': '442eae332e8bc140e18e6208b947b0cc6dd990feeb511f5adbbf81be35d53524',
  'version-not-a-version-earlier-above': '11d54dd56d05f8413228eb490c68b585ab4b4fbff2c9396d3d9bcddeedcb4485',
  'version-not-a-version-earlier-below': 'fa74b14ab66d90e0cc1f159413028cb3a2bb2630081f371729bd722717fc88f4',
  'version-overflowing': '43706d91cf677fdfe3bc08358cb692f755c0b12c5b9ec00fe4a280e13dcf1d23',
  'version-overflowing-bare': '99227a6a547d531e35de8bd75b3ea0ef15ea3554cbae543db707ed2dba70ae94',
  'version-unreadable': 'c53675dd24ef1da6e97b5ed198c71f7533e8d63f4ace510e44a2775751a3594b',
  'version-unreadable-bare': '082bbaf9cc750f3b1f4681f868ecaee00e8a58ddf457f97462cb5a66dd2fd414',
  'version-unreadable-earlier-above': 'fb474bc84e76b2c3e5e20d4c4000e55950da676e035a56d729e5f83e85df67cf',
  'version-unreadable-earlier-below': '34c5e4ba3a5d2cd316f439c38269235dc827ef0c2507da34f01e16f83d7428b2',
};
// The teardown plan goldens the move changed (the others are unchanged and need no lineage), as they were at EARLIER.
const TEARDOWN = {
  'alias-receipt': '2e1883955797a84c5dca1e1b177419581ad1ff7ed1c1398b0ed1a16f85975cf1',
  'invalid-spec': 'f6c472dd28cbac2f18432c59892fc4744b38907a206888ca37802b850444c130',
  'linked-workspace': '241b3f0fb1badabd30e7e4cb65b75d52cbbfc00bc4e310f59840b5ff31346bc2',
  'malformed-receipt': 'c3b26c241671c1aae0689c63eb70477aa0d61a5a5f6a2c074f2dada910e2849b',
  'misnamed-receipt': 'feff4912bc9e4200a5b4818e1e8e3c406d778d073eef13e29bbb58d5cd967556',
  'no-workspace-navigated': '07084e2ae7c743f7ebcf8e8faa9f9bfd32408e3510e9f5b8a0c23da0be5ca932',
  'overflow': 'db8230d214de290766fc884a6947c6f8a2c9e1f5bdf064921df82d962fb4975d',
  'pages': 'f4d81b8bc32a67b879919622169efb6ef90f7067492232434f8c2a0dceb9c502',
  'pages-navigated': '108ddf8d9cedf2a719fd158d8c1caddcde53cfa1b5910244e839a6fb76948aee',
  'pending': '58e082a40dd8e60a1a76a94f4f05ec9e28d53c696d6f6c4aa6bc59fef01791ae',
  'pending-only': 'd0451600ba86e37634edd59b93bd9001c85e2ec44cdd8472d89473a84bbc1f78',
  'teardown-receipt': '2dc4b240ff0a61ceab1550f46f9a4226b780f0d426346ce5c4b2fea23bbcae28',
  'unauthorized': 'e6934149d12003b0e1d93aa0fadcae16a2c3e8ddbeee24cce07b7ac34c1348d2',
  'unrelated-names': '50a342f46547dc40241907e677e78cacb4f3651928fc009ec234ec430b82a56b',
};
const OLDER = '0c291daf30ce34d9b38de3732220e75b24156e27ae9da2ca80c35e8c7db219e3';

function holds(name, today, back, forward, pinned) {
  const earlier = back(today);
  assert.equal(L.sha256(L.canonical(earlier)), pinned, `${name}: today's golden, walked back through the named differences, is the golden at ${EARLIER}`);
  assert.equal(L.canonical(forward(earlier)), L.canonical(today), `${name}: the golden at ${EARLIER}, walked forward, is today's golden`);
}

test(`every download golden is its ${EARLIER} golden plus the named differences`, () => {
  const names = fs.readdirSync(DOWNLOAD_DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.approved.json')).map((f) => f.slice(0, -5)).sort();
  assert.deepEqual(names, Object.keys(DOWNLOAD).sort(), 'one pinned earlier golden per download golden');
  for (const name of names) {
    holds(name, read(goldenFile(name)), (r) => L.downloadBack(name, r), (r) => L.downloadForward(name, r), DOWNLOAD[name]);
  }
});

test(`every changed teardown plan golden is its ${EARLIER} golden with the ids moved and the names derived from them`, () => {
  for (const [name, pinned] of Object.entries(TEARDOWN)) {
    holds(name, read(path.join(TEARDOWN_DIR, `${name}.json`)), (r) => L.teardownBack(name, r), (r) => L.teardownForward(name, r), pinned);
  }
});

test(`the older read's golden is its ${EARLIER} golden with the page id and the hashes of the two files that carry it moved`, () => {
  const today = read(OLDER_FILE);
  const { back, note } = L.olderBack(today);
  assert.equal(L.sha256(L.canonical(back)), OLDER);
  assert.equal(L.canonical(L.olderForward(back, note)), L.canonical(today));
});

// The walk is strict: a golden with one more read, one other id, or one other byte in a file no longer walks back to its pinned text.
test('a difference the list does not name fails the walk', () => {
  const name = 'managed-form';
  const today = read(goldenFile(name));
  const pinned = DOWNLOAD[name];
  const back = (r) => L.sha256(L.canonical(L.downloadBack(name, r)));
  assert.equal(back(today), pinned);
  const extraRead = { ...today, requests: [...today.requests, today.requests[today.requests.length - 1]] };
  assert.notEqual(back(extraRead), pinned, 'an unnamed extra read');
  const at = today.requests.findIndex((r) => r.includes('?$select=formid [h1]'));
  const droppedCheck = { ...today, requests: today.requests.filter((r, i) => i !== at) };
  assert.throws(() => L.downloadBack(name, droppedCheck), /without the newer SDK's check on each side/, 'a form read by id with one of its checks missing');
  const otherId = JSON.parse(L.canonical(today).replace('00000000-0000-4000-8000-000000000878', '00000000-0000-4000-8000-000000000879'));
  assert.notEqual(back(otherId), pinned, 'an id the shift does not move');
  const file = Object.keys(today.files).find((f) => typeof today.files[f].text === 'string');
  const otherByte = { ...today, files: { ...today.files, [file]: { ...today.files[file], text: `${today.files[file].text} ` } } };
  assert.notEqual(back(otherByte), pinned, 'one more byte in a written file');
});
