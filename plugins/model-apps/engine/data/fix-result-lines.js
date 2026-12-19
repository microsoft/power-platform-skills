'use strict';
// A JSON text as JSON.stringify(value, null, 2) writes it, read back a line at a time and checked to be that one rendering of what it
// holds (data/fix-batch-settle.js reads a result written whole before a stop with it, so the result is never held whole). Pure: it is
// handed each line and calls back with each value; it reads nothing itself.

// The longest single value an orphan may hold (one row's outcome, with every value it wrote and read back): a longer one is not read on.
const MAX_VALUE_CHARS = 16 * 1024 * 1024;
// A value as JSON.stringify(result, null, 2) writes it `depth` spaces in.
const indented = (value, depth) => JSON.stringify(value, null, 2).split('\n').join(`\n${' '.repeat(depth)}`);

// A JSON text as JSON.stringify(value, null, 2) writes it, read a line at a time, e.g.
//   {
//     "planId": "6f1c...",
//     "outcomes": [
//       {
//         "id": "...",
//         "status": "applied"
//       },
//   ...
//   }
// Each value is handed to `onValue` as it is read: one at a time for the members of an object or the elements of an array whose path is
// in `streamed` (each container also gives an `open` and an `end` with its member names), every other value whole. A value is taken only
// when it renders back to exactly the lines it was read from, so the text is the one rendering of what was handed over (no other spacing,
// no escape written another way, no trailing comma or missing one). `refuse()` is called (and throws) on anything else.
function createJsonLines({ streamed, onValue, refuse }) {
  const stack = [];
  let value = null;
  let done = false;
  const spaces = (n) => ' '.repeat(n);
  const member = (frame, key, comma) => {
    if (frame.count > 0 && !frame.comma) refuse();
    frame.count += 1;
    frame.comma = comma;
    if (key !== undefined) frame.keys.push(key);
  };
  function finishValue() {
    const v = value;
    value = null;
    const comma = v.lines[v.lines.length - 1].endsWith(',');
    const text = [v.open, ...v.lines.slice(1)].join('\n');
    let parsed;
    try {
      parsed = JSON.parse(comma ? text.slice(0, -1) : text);
    } catch {
      refuse();
    }
    if (`${v.head}${indented(parsed, v.indent)}${comma ? ',' : ''}` !== v.lines.join('\n')) refuse();
    member(stack[stack.length - 1], v.key, comma);
    onValue({ path: v.path, key: v.key, value: parsed });
  }
  function line(text) {
    if (done) refuse();
    if (value) {
      value.lines.push(text);
      value.chars += text.length;
      if (value.chars > MAX_VALUE_CHARS) refuse();
      const close = `${spaces(value.indent)}${value.open === '{' ? '}' : ']'}`;
      if (text === close || text === `${close},`) finishValue();
      return;
    }
    if (!stack.length) {
      if (text !== '{') refuse();
      stack.push({ indent: 0, close: '}', path: '', key: undefined, keys: [], count: 0, comma: false });
      return;
    }
    const top = stack[stack.length - 1];
    const close = `${spaces(top.indent)}${top.close}`;
    if (text === close || text === `${close},`) {
      const comma = text.endsWith(',');
      if (top.count === 0 || top.comma) refuse();
      stack.pop();
      if (stack.length) member(stack[stack.length - 1], top.key, comma);
      else if (comma) refuse();
      else done = true;
      onValue({ path: top.path, end: true, keys: top.keys, count: top.count });
      return;
    }
    const indent = top.indent + 2;
    if (!text.startsWith(spaces(indent)) || text[indent] === ' ') refuse();
    let body = text.slice(indent);
    let key;
    if (top.close === '}') {
      const m = /^("(?:[^"\\]|\\.)*"): (.*)$/.exec(body);
      if (!m) refuse();
      try {
        key = JSON.parse(m[1]);
      } catch {
        refuse();
      }
      if (JSON.stringify(key) !== m[1]) refuse();
      body = m[2];
    }
    const path = top.close === '}' ? (top.path ? `${top.path}.${key}` : key) : `${top.path}[]`;
    if (body === '{' || body === '[') {
      if (streamed.has(path)) {
        stack.push({ indent, close: body === '{' ? '}' : ']', path, key, keys: [], count: 0, comma: false });
        onValue({ path, open: body });
      } else {
        value = { indent, path, key, open: body, head: text.slice(0, -1), lines: [text], chars: text.length };
      }
      return;
    }
    const comma = body.endsWith(',');
    const single = comma ? body.slice(0, -1) : body;
    let parsed;
    try {
      parsed = JSON.parse(single);
    } catch {
      refuse();
    }
    if (JSON.stringify(parsed) !== single) refuse();
    member(top, key, comma);
    onValue({ path, key, value: parsed });
  }
  return {
    line,
    finish() {
      if (!done || value) refuse();
    },
  };
}

module.exports = { createJsonLines, indented };
