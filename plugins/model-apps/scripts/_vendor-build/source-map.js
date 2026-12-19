'use strict';
// Reads the source map esbuild writes for the core, so a build-time check can say which module a byte of the minified output
// came from. The map is held in memory only (build-sdk.js builds with `write: false`); it is never written beside the vendored
// files, because it names the SDK's source paths and carries no runtime value.
//
// The format is Source Map v3 (https://tc39.es/ecma426/): `mappings` is one group per generated line, separated by `;`; each
// group is segments separated by `,`; each segment is 1, 4 or 5 base64 VLQ fields:
//   [generatedColumn, sourceIndex, originalLine, originalColumn, nameIndex?]
// every field but the first relative to the same field of the previous segment (the generated column resets on each line).
// e.g. "AAAA,SAAS;AACA" = line 0: col 0 -> source 0 1:1, col 9 -> source 0 1:10; line 1: col 0 -> source 0 2:1.
// esbuild names a segment (the 5th field) where it renamed an identifier, which is what the build reads as the source name
// of a minified class or function.
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// `unmapped`: also return each 1-field segment (generated text the map gives no source for, such as esbuild's runtime helpers) as
// `{ column, source: null }`, so a reader that partitions the output can tell where a module's text ends.
function decodeMappings(map, { unmapped = false } = {}) {
  const lines = [];
  let source = 0;
  let line = 0;
  let column = 0;
  let name = 0;
  for (const group of String(map.mappings).split(';')) {
    const segments = [];
    let generated = 0;
    if (group) {
      for (const text of group.split(',')) {
        const fields = [];
        let shift = 0;
        let value = 0;
        for (const ch of text) {
          const digit = B64.indexOf(ch);
          if (digit < 0) throw new Error(`the source map has a character that is not base64 VLQ: ${JSON.stringify(ch)}`);
          value += (digit & 31) << shift;
          if (digit & 32) {
            shift += 5;
          } else {
            fields.push(value & 1 ? -(value >>> 1) : value >>> 1);
            value = 0;
            shift = 0;
          }
        }
        generated += fields[0];
        if (fields.length < 4) {
          if (unmapped) segments.push({ column: generated, source: null, line: null, originalColumn: null, name: null });
          continue;
        }
        source += fields[1];
        line += fields[2];
        column += fields[3];
        let named = null;
        if (fields.length > 4) {
          name += fields[4];
          named = map.names[name];
        }
        segments.push({ column: generated, source: map.sources[source], line, originalColumn: column, name: named });
      }
    }
    lines.push(segments);
  }
  return lines;
}

// Offsets of each line start in `text`, for turning a parser's character offset into the map's line and column.
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

/**
 * A lookup over one generated file and its map: `at(offset)` is the segment that starts exactly at `offset` (or null), and
 * `within(offset)` the segment that covers it (the last one at or before it on its line, or null).
 */
function sourceMapLookup(text, map) {
  const lines = decodeMappings(map);
  const starts = lineStarts(text);
  const position = (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return { line: lo, column: offset - starts[lo] };
  };
  const within = (offset) => {
    const { line, column } = position(offset);
    let best = null;
    for (const segment of lines[line] || []) {
      if (segment.column <= column) best = segment; else break;
    }
    return best;
  };
  const at = (offset) => {
    const best = within(offset);
    return best && best.column === position(offset).column ? best : null;
  };
  return { at, within };
}

/**
 * A source path as the map names it, without the folders that differ from one build to the next: the SDK's checkout or the
 * scratch copy of a commit becomes `<sdk>/`, the third-party install `<deps>/`. The map names paths relative to the output
 * file, e.g. `../../.work/maker-sdk-at-Ab12/packages/cds-maker-sdk/src/errors/index.ts`, or `../deps/node_modules/lodash/_root.js`.
 */
function normalisedSource(source, { sdkRoots = [] } = {}) {
  const slashed = String(source).replace(/\\/g, '/');
  const deps = slashed.indexOf('/node_modules/');
  if (deps >= 0) return `<deps>/${slashed.slice(deps + '/node_modules/'.length)}`;
  for (const root of sdkRoots) {
    const prefix = `${String(root).replace(/\\/g, '/').replace(/\/+$/, '')}/`;
    if (slashed.toLowerCase().startsWith(prefix.toLowerCase())) return `<sdk>/${slashed.slice(prefix.length)}`;
  }
  const packages = slashed.indexOf('/packages/');
  if (packages >= 0) return `<sdk>/${slashed.slice(packages + 1)}`;
  return slashed.replace(/^(\.\.\/)+/, '');
}

module.exports = { decodeMappings, sourceMapLookup, normalisedSource, lineStarts };
