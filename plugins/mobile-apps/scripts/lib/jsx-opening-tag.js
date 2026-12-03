'use strict';

function skipTrivia(source, start) {
  let i = start;
  while (i < source.length) {
    if (/\s/.test(source[i])) i++;
    else if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) return -1;
      i = end + 2;
    } else if (source.startsWith('//', i)) {
      i += 2;
      while (i < source.length && !/[\r\n\u2028\u2029]/.test(source[i])) i++;
    } else break;
  }
  return i;
}

function quotedEnd(source, start, mode) {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    if (mode !== 'jsx' && source[i] === '\\') i++;
    else if (source[i] === quote) return i + 1;
    else if (quote === '`' && source.startsWith('${', i)) {
      if (mode === 'literal') return -1;
      const end = expressionEnd(source, i + 1);
      if (end < 0) return -1;
      i = end - 1;
    }
  }
  return -1;
}

function expressionEnd(source, start) {
  let depth = 1;
  let expectsValue = true;
  const word = /[\w$]+/y;
  const regexp = /\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[a-z]*/iy;
  for (let i = start + 1; i < source.length;) {
    i = skipTrivia(source, i);
    if (i < 0 || i >= source.length) return -1;
    const c = source[i];
    if (c === '"' || c === "'" || c === '`') {
      i = quotedEnd(source, i);
      if (i < 0) return -1;
      expectsValue = false;
      continue;
    }
    // In a value position, braces in a regexp are not expression delimiters.
    regexp.lastIndex = i;
    if (c === '/' && expectsValue && regexp.test(source)) {
      i = regexp.lastIndex;
      expectsValue = false;
      continue;
    }
    word.lastIndex = i;
    const token = word.exec(source);
    if (token) {
      i = word.lastIndex;
      expectsValue = /^(?:return|throw|case|yield|await|void|typeof|delete|in|of|instanceof)$/.test(token[0]);
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
    expectsValue = '([{=,:;!&|?+*%~^>/-'.includes(c);
    i++;
  }
  return -1;
}

// Start immediately after the tag name. Only a top-level '>' terminates the tag.
function readJsxOpeningTag(source, start) {
  const attributes = new Map();
  const name = /[A-Za-z_$][\w$:.-]*/y;
  let i = start;
  // A generic component can have type arguments before its first prop.
  if (source[i] === '<') {
    let depth = 1;
    i++;
    while (depth > 0) {
      i = skipTrivia(source, i);
      if (i < 0 || i >= source.length) return null;
      const c = source[i];
      if (c === '"' || c === "'" || c === '`') {
        i = quotedEnd(source, i);
        if (i < 0) return null;
      } else {
        if (c === '<') depth++;
        if (c === '>' && source[i - 1] !== '=') depth--;
        i++;
      }
    }
  }
  while (i < source.length) {
    i = skipTrivia(source, i);
    if (i < 0) return null;
    if (source[i] === '>') return { end: i, attributes };
    if (source.startsWith('/>', i)) return { end: i + 1, attributes };
    if (source[i] === '{') {
      i = expressionEnd(source, i);
      if (i < 0) return null;
      continue;
    }
    name.lastIndex = i;
    const match = name.exec(source);
    if (!match) return null;
    i = name.lastIndex;
    i = skipTrivia(source, i);
    if (i < 0) return null;
    if (source[i] !== '=') {
      attributes.set(match[0], true);
      continue;
    }
    i = skipTrivia(source, i + 1);
    if (i < 0) return null;
    const valueStart = i;
    if (source[i] === '{') i = expressionEnd(source, i);
    else if (source[i] === '"' || source[i] === "'") i = quotedEnd(source, i, 'jsx');
    else return null;
    if (i < 0) return null;
    attributes.set(match[0], source.slice(valueStart, i));
  }
  return null;
}

function stringLiteral(value) {
  if (typeof value !== 'string') return null;
  if (value[0] === '"' || value[0] === "'") return value.slice(1, -1);
  const start = skipTrivia(value, 1);
  if (start < 0 || !['"', "'", '`'].includes(value[start])) return null;
  const end = quotedEnd(value, start, 'literal');
  if (end < 0 || skipTrivia(value, end) !== value.length - 1) return null;
  return value.slice(start + 1, end - 1);
}

module.exports = { readJsxOpeningTag, stringLiteral };
