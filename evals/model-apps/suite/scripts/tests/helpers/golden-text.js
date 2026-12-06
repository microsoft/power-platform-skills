'use strict';
// Reads a golden that a test compares as TEXT against vectors it produced (`${JSON.stringify(vectors, null, 1)}\n`, always LF).
// Git stores the golden with LF line ends, but a Windows checkout with core.autocrlf writes it out with CRLF, so a byte compare
// fails there on every line while the content is the same. Normalising the line ends of what was read keeps the comparison about
// the content — every decision and word — and the same on every platform; a CR anywhere else is still a difference.
const fs = require('node:fs');

const readGoldenText = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

module.exports = { readGoldenText };
