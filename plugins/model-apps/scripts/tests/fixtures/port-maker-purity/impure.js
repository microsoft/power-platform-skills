'use strict';
// Makers that are NOT pure, one kind of work each: the purity guard's probe must report every one (architecture-engine-layers.test.js).
const fs = require('node:fs');
const { readFileSync } = require('node:fs');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');

const port = () => Object.freeze({ read: () => null });

module.exports = {
  filePort: () => (fs.existsSync(__filename), port()),
  takenFilePort: () => (readFileSync(__filename), port()),
  envPort: () => (process.env.PATH, port()),
  clockPort: () => (Date.now(), port()),
  datePort: () => (new Date(), port()),
  timerPort: () => (clearTimeout(setTimeout(() => {}, 1)), port()),
  randomPort: () => (Math.random(), port()),
  cryptoPort: () => (crypto.randomUUID(), port()),
  childPort: () => (typeof childProcess.execFileSync === 'function' && childProcess.execFileSync(process.execPath, ['-e', '0']), port()),
  loadingPort: () => (require('./loaded.js'), port()),
  openPort: () => ({ read: () => null }),
  dataPort: () => Object.freeze({ read: () => null, limit: 3 }),
  inheritedPort: () => Object.freeze(Object.create({ read: () => null })),
  accessorPort: () => Object.freeze({ get read() { return () => null; } }),
};
