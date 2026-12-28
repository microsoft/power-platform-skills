'use strict';
// The pure rule of host/output-redaction.js: how a text is read for a token and what is taken out of it (prepare, redactWith, redactTokens)
// - split from its Node binding, which keeps what is the process's: the tokens it obtained, the guards on stdout, stderr, the error that
// ends the process and the files it writes, util.inspect, and the Buffer it hands back. The binding's header says what is read, why and
// where. Nothing here reads the process, the clock or the file system, and no Node built-in or Buffer is named. The spellings of a token
// (contract/token-spellings.js) and the masking of bytes (contract/token-bytes.js) are their own modules beside it.
//
// The readers below hand back three numbers besides the code they return (the width, code and start of the last character readSpelled
// read) in a register the caller owns (`spelled`: one for each prepared set of tokens, and one for each escape finishEscape completes).
// They are scratch for the read in progress, set before each use and never read across reads, so the rule is the same whichever read
// came before; and the module holds no state, so two readers can never share it.
const { TOKEN_MARKER, MIN_TOKEN_PART_LENGTH, needlesOf } = require('../support/token-scrub.js');
const { MIN_TOKEN_LENGTH, spellingsOf } = require('./token-spellings.js');
// A token known only by its SHAPE, and the query string of a URL in error text: a rule of its own (token-shapes.js), re-exported here with the rest of how output is read.
const { namesCredential, shapeSpans, redactShapes, mayHoldShape, mayHoldInResult, shapeReplacer, resultReplacer, resultReading, urlWithoutQuery, withoutQueryStrings, requestErrorText } = require('./token-shapes.js');

// ---- Reading a text as it spells a token ----------------------------------------------------------------------------------------------------------------------------------------------------------

// White space as a regular expression's `\s` reads it: a fold can be made of any of it, and the plugin's own tests normalize a text with that class.
function isSpace(unit) {
  return unit === 0x20 || (unit >= 0x09 && unit <= 0x0d) || unit === 0xa0 || unit === 0x1680 || (unit >= 0x2000 && unit <= 0x200a)
    || unit === 0x2028 || unit === 0x2029 || unit === 0x202f || unit === 0x205f || unit === 0x3000 || unit === 0xfeff;
}

// A needle the reader cannot read: it holds white space, which the reader skips, a backslash, which it reads as the start of an escape, or an ESC, which it reads as the start of a terminal colour code. Such a token is
// searched for literally (see redactWith).
function unreadable(needle) {
  for (let i = 0; i < needle.length; i += 1) {
    const unit = needle.charCodeAt(i);
    if (unit === 0x5c || unit === 0x1b || isSpace(unit)) return true;
  }
  return false;
}

const hexValue = (unit) => (unit >= 0x30 && unit <= 0x39 ? unit - 0x30 : unit >= 0x41 && unit <= 0x46 ? unit - 0x37 : unit >= 0x61 && unit <= 0x66 ? unit - 0x57 : -1);

// What the reader makes of one item: -1 nothing (a fold), a character's code, or DUAL - an escape that is read two ways, because nothing in a text says whether its backslash is an escape or a literal backslash: as the
// escape (`out[PRIMARY]`: the character it stands for, or -1 for one that is white space or a control character) and as the letters after the backslashes (`out[LITERAL_FROM]` up to the item's end: `n`, `u0073`, `x41`).
// A register the caller made once and not part of a result: this runs for every character of a text that may be megabytes long, and an object for each would be most of its cost.
const DUAL = -2;
const WIDTH = 0;
const PRIMARY = 1;
const LITERAL_FROM = 2;
const register = () => new Int32Array(3);

// The item at `at` that begins with a backslash. A RUN of backslashes and what follows it is ONE item, whatever the run's length (JSON inside JSON doubles every backslash), and it is always read whole, so that a match
// never leaves half of an escape behind:
//   `\u0073` `\\u0073` (either case of hex)     -> 's', or the letters `u0073`               width of the run + 5   (a white space it spells is nothing)
//   `\x73` (how util.inspect escapes a control)  -> 's', or the letters `x73`                 width of the run + 3
//   `\/`                                         -> '/'                                       width of the run + 1
//   `\n` `\r` `\t` `\f` `\b` `\v`                -> nothing (a line break, a control), or the letter itself   width of the run + 1
//   any other backslash run, before anything else or at the end of the text - a STRAY backslash between two characters of a token: nothing, a fold, width of the run (what follows is read on its own)
// https://www.rfc-editor.org/rfc/rfc8259#section-7 lists the escapes of a JSON string; util.inspect adds `\x..` and `\v` for a JavaScript string. A run read as one item (and not one backslash at a time) is what keeps a
// long run of backslashes from being read again at each of them: the reader stays linear.
function readEscape(text, at, out) {
  let end = at + 1;
  while (text.charCodeAt(end) === 0x5c) end += 1;
  const run = end - at;
  const letter = text.charCodeAt(end);
  const digits = letter === 0x75 ? 4 : letter === 0x78 ? 2 : 0;
  if (digits > 0) {
    let decoded = 0;
    for (let i = 1; i <= digits && decoded >= 0; i += 1) {
      const value = hexValue(text.charCodeAt(end + i));
      decoded = value < 0 ? -1 : (decoded << 4) | value;
    }
    if (decoded >= 0) {
      out[WIDTH] = run + 1 + digits;
      out[PRIMARY] = isSpace(decoded) ? -1 : decoded;
      out[LITERAL_FROM] = end;
      return DUAL;
    }
  } else if (letter === 0x2f) {
    out[WIDTH] = run + 1;
    return 0x2f;
  } else if (letter === 0x6e || letter === 0x72 || letter === 0x74 || letter === 0x66 || letter === 0x62 || letter === 0x76) {
    out[WIDTH] = run + 1;
    out[PRIMARY] = -1;
    out[LITERAL_FROM] = end;
    return DUAL;
  }
  out[WIDTH] = run;
  return -1;
}

// The most parameter bytes a terminal colour code is read with: util.inspect writes two or three (`\u001b[32m`); a longer one is no code anybody prints, and a bound keeps the reader from scanning on.
const MAX_CODE_PARAMETERS = 32;

// Where the terminal code that begins at `at` (an ESC) ends, or -1 for an ESC that does not begin one: ESC, `[`, up to MAX_CODE_PARAMETERS parameter and intermediate bytes (0x20-0x3f), and one final byte (0x40-0x7e) -
// a control sequence of ECMA-48 (https://ecma-international.org/publications-and-standards/standards/ecma-48/, section 5.4), the shape of every colour code (`\u001b[32m`, `\u001b[1;31m`, `\u001b[39m`).
function codeEnd(text, at) {
  if (text.charCodeAt(at + 1) !== 0x5b) return -1;
  const limit = at + 2 + MAX_CODE_PARAMETERS;
  for (let i = at + 2; i <= limit; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0x40 && unit <= 0x7e) return i + 1;
    if (!(unit >= 0x20 && unit <= 0x3f)) return -1;
  }
  return -1;
}

// What may stand between the quote, the plus sign and the line break that join the pieces of a long string: spaces, tabs and - on a console that prints in colours - the codes that end one piece's colour and begin the next's.
function skipJoin(text, at) {
  let i = at;
  for (;;) {
    const unit = text.charCodeAt(i);
    if (unit === 0x20 || unit === 0x09) {
      i += 1;
      continue;
    }
    const end = unit === 0x1b ? codeEnd(text, i) : -1;
    if (end < 0) return i;
    i = end;
  }
}

// A long string as `util.inspect` prints it - `console.error(error)` prints the body an error keeps that way - is cut after each line break and the pieces are joined as source code joins them; on a console that prints in
// colours (a terminal, or FORCE_COLOR=1) each piece is wrapped in its own colour codes:
//   message: 'Rejected bearer abcdefgh\r\n' +                         message: \u001b[32m'Rejected bearer abcdefgh\r\n'\u001b[39m +
//     ' ijklmnop\r\n' +                                                 \u001b[32m' ijklmnop\r\n'\u001b[39m +
//     ' qrstuvwx'                                                       \u001b[32m' qrstuvwx'\u001b[39m
// The closing quote, the codes, the plus sign, the line break, the indentation and the same quote again stand where the string has no character, so they are skipped like a fold. Anything else after a quote is the quote, a
// character of its own.
function readContinuation(text, at, quote, out) {
  let i = skipJoin(text, at + 1);
  if (text.charCodeAt(i) !== 0x2b) return quote;
  i = skipJoin(text, i + 1);
  if (text.charCodeAt(i) === 0x0d) i += 1;
  if (text.charCodeAt(i) !== 0x0a) return quote;
  i = skipJoin(text, i + 1);
  if (text.charCodeAt(i) !== quote) return quote;
  out[WIDTH] = i + 1 - at;
  return -1;
}

// `skip` says what an ASCII character is to the reader: 0 a character like any other, 1 white space, 2 a quote that may begin a continuation (it is 0 where a needle holds that character), 3 an ESC - a terminal code, or a
// lone ESC, is a fold: a console that prints in colours puts codes between the pieces of a string, and a colourful log line can put one anywhere.
function readSpelled(text, at, skip, out) {
  const unit = text.charCodeAt(at);
  out[WIDTH] = 1;
  if (unit === 0x5c) return readEscape(text, at, out);
  if (unit < 128) {
    const kind = skip[unit];
    if (kind === 0) return unit;
    if (kind === 1) return -1;
    if (kind === 3) {
      const end = codeEnd(text, at);
      if (end > 0) out[WIDTH] = end - at;
      return -1;
    }
    return readContinuation(text, at, unit, out);
  }
  return isSpace(unit) ? -1 : unit;
}

// The longest proper prefix of `needle.slice(0, i + 1)` that is also its suffix, for each i: where a search for the needle goes on after a mismatch, so that it never reads a character twice
// (https://en.wikipedia.org/wiki/Knuth%E2%80%93Morris%E2%80%93Pratt_algorithm). `unitAt(i)` is the needle's unit i, so that the same table is made for a needle read forwards, read backwards, or as bytes.
function borders(size, unitAt) {
  const table = new Int32Array(size);
  for (let i = 1, k = 0; i < size; i += 1) {
    const unit = unitAt(i);
    while (k > 0 && unit !== unitAt(k)) k = table[k - 1];
    if (unit === unitAt(k)) k += 1;
    table[i] = k;
  }
  return table;
}
const failureTable = (needle) => borders(needle.length, (i) => needle.charCodeAt(i));
// The same of the needle read from its end: what the start of a text is matched against (endsAtStart).
const reversedFailureTable = (needle) => borders(needle.length, (i) => needle.charCodeAt(needle.length - 1 - i));

// How many units at the START of a sequence are the END of a needle: KMP over the needle read backwards (`reversed`, its table), fed the first `length` units of the sequence backwards, so that the state it is left in is
// the longest end of the needle that the sequence begins with (the needle may also be found whole: then it is the needle's length). `needleUnit(i)` and `unitAt(i)` give unit i of the needle and of the sequence.
function endsAtStart(size, needleUnit, reversed, length, unitAt) {
  let state = 0;
  for (let i = length - 1; i >= 0; i -= 1) {
    const unit = unitAt(i);
    while (state > 0 && (state === size || needleUnit(size - 1 - state) !== unit)) state = reversed[state - 1];
    if (state < size && needleUnit(size - 1 - state) === unit) state += 1;
  }
  return state;
}

// How many readings of ONE needle that took an escape's letters (and not the escape) the search follows at once. A random token keeps one or two alive on any text, and a needle that is one letter over and over keeps
// one per letter; more than this needs a text made to match the needle almost everywhere - i.e. made by someone who has the token. The bound keeps the cost linear on any text: past it the search does not guess which
// reading to drop (a dropped one could be the token), it fails, and every caller fails closed (a stream writes WITHHELD, a file is not written).
const MAX_READINGS = 128;
const TOO_MANY_READINGS = 'output-redaction: a text holds too many ways to read a token for it to be checked';

// Everything the search needs of a set of tokens, made once and not for each text: the needles it can read (the tokens, their parts and their spellings) and each one's failure tables, the first character of each (a text is
// only looked at closely where one could start, or where a needle is already being matched), what the reader skips, and the needles that still need a literal search because the reader cannot read them - every needle
// of a token that has one such (as before), and a spelling that is one.
function prepare(tokens) {
  const live = [...new Set(tokens.filter((token) => typeof token === 'string' && token !== ''))];
  if (live.length === 0) return null;
  const plain = [...new Set(live.flatMap(needlesOf))];
  const spelled = [...new Set(live.flatMap(spellingsOf))].filter((spelling) => !plain.includes(spelling));
  const every = [...plain, ...spelled];
  const needles = every.filter((needle) => !unreadable(needle));
  const skip = new Uint8Array(128);
  for (const unit of [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20]) skip[unit] = 1;
  for (const unit of [0x22, 0x27, 0x60]) skip[unit] = 2;
  skip[0x1b] = 3;
  const firstUnits = new Uint8Array(65536);
  // Every character any needle holds: a text whose first characters are not all among them cannot begin with the end of one (takeLeadingSuffix).
  const inNeedles = new Uint8Array(65536);
  for (const needle of needles) {
    firstUnits[needle.charCodeAt(0)] = 1;
    for (let i = 0; i < needle.length; i += 1) {
      const unit = needle.charCodeAt(i);
      inNeedles[unit] = 1;
      if (unit < 128) skip[unit] = 0;
    }
  }
  const longest = needles.reduce((length, needle) => Math.max(length, needle.length), 0);
  return {
    needles,
    every,
    tables: needles.map(failureTable),
    reversedTables: needles.map(reversedFailureTable),
    longest,
    firstUnits,
    inNeedles,
    skip,
    literal: [...live.filter((token) => needlesOf(token).some(unreadable)).flatMap(needlesOf), ...spelled.filter(unreadable)],
    // The search's working memory, kept with what it is made for: a stream is written in many small pieces, and an array of the longest needle's length made for each would cost more than the search. The search
    // never calls out and never starts another, so one set at a time is all there is.
    starts: new Int32Array(Math.max(longest, 1)),
    states: new Int32Array(needles.length),
    // What readSpelled hands back besides a code (WIDTH, PRIMARY, LITERAL_FROM), for the reads made with this set.
    spelled: register(),
    // The first characters a text spells, where each begins and ends: what its start is matched against (takeLeadingSuffix).
    lead: { codes: new Int32Array(Math.max(longest, 1)), begins: new Int32Array(Math.max(longest, 1)), ends: new Int32Array(Math.max(longest, 1)) },
    // The same needles as bytes, made the first time bytes are read (bytesOf).
    bytes: null,
    // For each needle, the readings that took an escape's letters: how far each is (`states`) and where it began (`begins`), with a second pair the next set is made in, and `slot` - for a state, 1 + its index in the next
    // set - so that two readings that have come equally far are kept once, with the earlier beginning (whatever the later one would find, the earlier one finds with a span that holds it).
    readings: needles.map((needle) => ({
      count: 0,
      states: new Int32Array(MAX_READINGS),
      begins: new Int32Array(MAX_READINGS),
      nextCount: 0,
      nextStates: new Int32Array(MAX_READINGS),
      nextBegins: new Int32Array(MAX_READINGS),
      slot: new Int32Array(needle.length + 1),
    })),
  };
}

// Puts a reading that has come `state` characters into the needle, begun at `begin`, into the next set of `readings`.
function keepReading(readings, state, begin) {
  const index = readings.slot[state] - 1;
  if (index >= 0) {
    if (begin < readings.nextBegins[index]) readings.nextBegins[index] = begin;
    return;
  }
  if (readings.nextCount === MAX_READINGS) {
    for (let i = 0; i < readings.nextCount; i += 1) readings.slot[readings.nextStates[i]] = 0;
    throw new RangeError(TOO_MANY_READINGS);
  }
  readings.nextStates[readings.nextCount] = state;
  readings.nextBegins[readings.nextCount] = begin;
  readings.nextCount += 1;
  readings.slot[state] = readings.nextCount;
}

// A reading that has come `state` characters into `needle`, begun at `begin`, read on through the letters `text[from, end)` of one escape: it ends there (a letter that is not the needle's next character), is a match
// (the span reaches to the end of the escape, so that no half of it is left), or goes on in the next set.
function readLetters(text, from, end, needle, readings, state, begin, spans) {
  let at = state;
  for (let j = from; j < end; j += 1) {
    if (needle.charCodeAt(at) !== text.charCodeAt(j)) return;
    at += 1;
    if (at === needle.length) {
      spans.push([begin, end]);
      return;
    }
  }
  keepReading(readings, at, begin);
}

// An escape that is read two ways (DUAL), spanning `[begin, end)`. For each needle the next set of readings is made of: every reading already followed, taking the escape as the character it stands for (or as nothing) AND
// as its letters; every alignment the main search follows (its state, and each shorter one that is also alive: the failure table's chain), taking the letters; and a new reading beginning at any of the letters. The main
// search then takes the escape's first reading itself. Returns whether any reading is alive.
function forkReadings(text, begin, end, prepared, read, spans) {
  const { needles, tables, longest, starts, states, readings: all, spelled } = prepared;
  const primary = spelled[PRIMARY];
  const from = spelled[LITERAL_FROM];
  let alive = false;
  for (let n = 0; n < needles.length; n += 1) {
    const needle = needles[n];
    const readings = all[n];
    readings.nextCount = 0;
    for (let i = 0; i < readings.count; i += 1) {
      const state = readings.states[i];
      const began = readings.begins[i];
      if (primary === -1) keepReading(readings, state, began);
      else if (needle.charCodeAt(state) === primary) {
        if (state + 1 === needle.length) spans.push([began, end]);
        else keepReading(readings, state + 1, began);
      }
      readLetters(text, from, end, needle, readings, state, began, spans);
    }
    for (let state = states[n]; state > 0; state = tables[n][state - 1]) readLetters(text, from, end, needle, readings, state, starts[(read - state) % longest], spans);
    const first = needle.charCodeAt(0);
    for (let j = from; j < end; j += 1) if (text.charCodeAt(j) === first) readLetters(text, j, end, needle, readings, 0, begin, spans);
    for (let i = 0; i < readings.nextCount; i += 1) readings.slot[readings.nextStates[i]] = 0;
    [readings.states, readings.nextStates] = [readings.nextStates, readings.states];
    [readings.begins, readings.nextBegins] = [readings.nextBegins, readings.begins];
    readings.count = readings.nextCount;
    if (readings.count > 0 || states[n] > 0) alive = true;
  }
  return alive;
}

// The most digits of the count util.inspect prints after a cut: a string's length is below 2^53, which has 16 digits; a bound keeps the look at a cut from reading on.
const MAX_COUNT_DIGITS = 16;

// ---- An escape cut between two writes ----------------------------------------------------------------------------------------------------------------------------------------------------------------

// Where an escape that a write ENDS inside begins - a run of backslashes at its end, or such a run and `u` with fewer than four hex digits after it, or `x` with fewer than two (readEscape's items, cut short) - or
// `length` when it ends on no such thing. `unitAt(i)` is unit i of the write (a character, or a byte: an escape is ASCII either way), read from `from` on. The edges of a write stop there, and the guard on a stream
// remembers it, so that the piece of a token before it and the one after it are each taken out and the escape is never cut in two: `{"error":"...\` and `/..."}` - a JSON `\/` written in two pieces - stay `\` and `/`.
function unfinishedEscape(unitAt, from, length) {
  const runStart = (at) => {
    let start = at;
    while (start - 1 >= from && unitAt(start - 1) === 0x5c) start -= 1;
    return start;
  };
  let digitsFrom = length;
  while (digitsFrom > from && digitsFrom > length - 3 && hexValue(unitAt(digitsFrom - 1)) >= 0) digitsFrom -= 1;
  for (let letterAt = digitsFrom - 1; letterAt < length; letterAt += 1) {
    if (letterAt - 1 < from) continue;
    const letter = unitAt(letterAt);
    const digits = length - letterAt - 1;
    if (((letter === 0x75 && digits <= 3) || (letter === 0x78 && digits <= 1)) && unitAt(letterAt - 1) === 0x5c) return runStart(letterAt - 1);
  }
  if (length - 1 >= from && unitAt(length - 1) === 0x5c) return runStart(length - 1);
  return length;
}

// The escape a write ended inside, kept as the stream's only memory of it: one backslash for its whole run (a run of any length is one item to readEscape) and what followed it - at most `\u` and three digits.
function openEscapeOf(unitAt, start, length) {
  let at = start;
  while (at < length && unitAt(at) === 0x5c) at += 1;
  let open = '\\';
  for (let i = at; i < length; i += 1) open += String.fromCharCode(unitAt(i));
  return open;
}

// How many units at the start of a write finish the escape the last write ended inside (`open`), and the escape still open after it when the write ends inside it too. `head` is the write's first units as a string
// (latin1 for bytes), as many as can belong to the escape: its leading backslashes and six more.
function finishEscape(open, head, wholeLength) {
  const joined = open + head;
  if (head.length === wholeLength && unfinishedEscape((i) => joined.charCodeAt(i), 0, joined.length) === 0) return { rest: wholeLength, open: openEscapeOf((i) => joined.charCodeAt(i), 0, joined.length) };
  const out = register();
  readEscape(joined, 0, out);
  return { rest: Math.min(wholeLength, Math.max(0, out[WIDTH] - open.length)), open: null };
}

// Whether the text says, at `at`, that what stands before it was CUT SHORT:
//   - util.inspect prints at most `maxStringLength` (10,000) characters of a string and then, after the closing quote - in colours, after the code that ends the string's colour - how many it left out
//     (https://nodejs.org/api/util.html#utilinspectobject-options):
//       body: 'Rejected bearer syntheticHeaderPartNotA'... 9876 more characters        body: \u001b[32m'Rejected bearer syntheticHe'\u001b[39m... 1 more character
//     with `"` or a backtick for the quote when the string holds a `'`;
//   - a text cut to a length by hand ends with an ellipsis: `...` (the plugin's own `briefReason`, features/tables/lost-table-read-back.js, cuts a platform message to 297 characters and adds it), or U+2026, the one-character ellipsis.
// Only an item that can begin one of them is looked at, and only while a needle is being read; the codes after a quote are read once, by the one quote before them, so the look costs no more than the text.
function cutsHere(text, at) {
  const unit = text.charCodeAt(at);
  if (unit === 0x2026) return true;
  if (unit === 0x2e) return text.charCodeAt(at + 1) === 0x2e && text.charCodeAt(at + 2) === 0x2e;
  if (unit !== 0x22 && unit !== 0x27 && unit !== 0x60) return false;
  let i = at + 1;
  while (text.charCodeAt(i) === 0x1b) {
    const end = codeEnd(text, i);
    if (end < 0) return false;
    i = end;
  }
  if (!text.startsWith('... ', i)) return false;
  const digits = i + 4;
  let j = digits;
  while (j - digits < MAX_COUNT_DIGITS && text.charCodeAt(j) >= 0x30 && text.charCodeAt(j) <= 0x39) j += 1;
  return j > digits && text.startsWith(' more character', j);
}

// A needle CUT SHORT where the search now is (a cut, or the end of a whole write): every alignment still being read - the search's own (its state; the shorter alignments in its failure chain end where it ends and
// begin later, so they are inside it) and every reading that took an escape's letters - that has come MIN_TOKEN_PART_LENGTH characters or more into a needle is that needle's beginning, from where it began to `end`,
// the end of the last item that spelled a character. They all end there, so one span from the earliest of them holds them all. The readings are at most MAX_READINGS a needle, as for every other item the search reads.
function takePrefixes(prepared, read, end, spans) {
  const { needles, longest, starts, states, readings: all } = prepared;
  let earliest = -1;
  for (let n = 0; n < needles.length; n += 1) {
    const state = states[n];
    if (state >= MIN_TOKEN_PART_LENGTH) {
      const begin = starts[(read - state) % longest];
      if (earliest < 0 || begin < earliest) earliest = begin;
    }
    const readings = all[n];
    for (let i = 0; i < readings.count; i += 1) {
      if (readings.states[i] >= MIN_TOKEN_PART_LENGTH && (earliest < 0 || readings.begins[i] < earliest)) earliest = readings.begins[i];
    }
  }
  if (earliest >= 0) spans.push([earliest, end]);
}

// A whole write that BEGINS with the end of a needle - what is left of a token whose first piece an earlier write took: the first characters the text spells, on the first reading (an escape is the character it stands for,
// or nothing; its letters are not followed here), and for each needle the longest of its ends that they are (endsAtStart). One of MIN_TOKEN_PART_LENGTH characters or more is taken out, from the first character spelled
// to the last of it: the white space before it stays. Such an end begins with MIN_TOKEN_PART_LENGTH characters that stand somewhere in its needle, so only a needle that holds the text's first ones is matched, and only
// as many characters are read as the longest of those needles has: a write of ordinary words costs one short look.
function takeLeadingSuffix(text, prepared, spans, from, to) {
  const { needles, reversedTables, skip, lead, spelled } = prepared;
  const { codes, begins, ends } = lead;
  let count = 0;
  let at = from;
  const readUpTo = (limit) => {
    while (at < to && count < limit) {
      const begin = at;
      let code = readSpelled(text, at, skip, spelled);
      at += spelled[WIDTH];
      if (code === DUAL) code = spelled[PRIMARY];
      if (code === -1) continue;
      codes[count] = code;
      begins[count] = begin;
      ends[count] = at;
      count += 1;
    }
  };
  readUpTo(MIN_TOKEN_PART_LENGTH);
  if (count < MIN_TOKEN_PART_LENGTH) return;
  for (let i = 0; i < MIN_TOKEN_PART_LENGTH; i += 1) if (prepared.inNeedles[codes[i]] === 0) return;
  const first = String.fromCharCode(...codes.subarray(0, MIN_TOKEN_PART_LENGTH));
  let reach = 0;
  for (const needle of needles) if (needle.length > reach && needle.includes(first)) reach = needle.length;
  if (reach === 0) return;
  readUpTo(reach);
  let longestEnd = 0;
  for (let n = 0; n < needles.length; n += 1) {
    const needle = needles[n];
    if (!needle.includes(first)) continue;
    const length = endsAtStart(needle.length, (i) => needle.charCodeAt(i), reversedTables[n], Math.min(count, needle.length), (i) => codes[i]);
    if (length > longestEnd) longestEnd = length;
  }
  if (longestEnd >= MIN_TOKEN_PART_LENGTH) spans.push([begins[0], ends[longestEnd - 1]]);
}

// Every needle searched for in ONE pass over the items the text spells, in time that grows with the text: a search that starts again at every character takes seconds on a text that is a needle's first thousand
// characters over and over. A needle's state is how many of its first characters the last items spell - on the escapes' first readings (as the character an escape stands for, or nothing), as Knuth-Morris-Pratt does it.
// An escape that can also be its letters (a literal backslash before an `n`) starts readings that the search follows next to it, a bounded set (forkReadings). A match runs from where the first of its characters is
// spelled to where its last ends - the folds and escapes between them are inside it, and the white space before and after is not. `starts` remembers where each of the last items began, in a ring as long as the longest
// needle, which is all a match can reach back over; an item that cannot start a match while no needle is being matched is counted and not stored, because no match will ever ask for its start. Where the text says it was cut
// (cutsHere), and - with `edges` - at its end, the alignments still being read that have come MIN_TOKEN_PART_LENGTH characters or more are a needle cut short (takePrefixes); with `edges`, a needle's end at the start of
// the text is one too (takeLeadingSuffix). The spans of all the needles are then merged where they overlap (a token and its parts do) and each merged span is replaced by one marker; two spans that only touch stay two,
// as two tokens written one after the other are two. With `edges`, the text is read from `from` (where an escape the last write ended inside is finished: see unfinishedEscape) up to an escape it ends inside, so that
// no span ever takes part of an escape.
function takeOutSpelled(text, prepared, edges, start = 0) {
  const { needles, tables, longest, firstUnits, skip, starts, states, readings: all, spelled } = prepared;
  const count = needles.length;
  const stop = edges ? unfinishedEscape((i) => text.charCodeAt(i), start, text.length) : text.length;
  states.fill(0);
  for (const readings of all) readings.count = 0;
  const spans = [];
  let read = 0;
  let matching = false;
  // Where the last item that spells a character - or may: an escape read two ways - ends. A needle cut short ends there; the white space, colour codes and stray backslashes after it stay, as they do after a match.
  let lastEnd = 0;
  for (let at = start; at < stop;) {
    if (matching) {
      // Only a quote, a dot or an ellipsis can begin a cut: looked for here, and not in a call for every character of a token.
      const unit = text.charCodeAt(at);
      if ((unit === 0x27 || unit === 0x2e || unit === 0x22 || unit === 0x60 || unit === 0x2026) && cutsHere(text, at)) takePrefixes(prepared, read, lastEnd, spans);
    }
    const begin = at;
    let code = readSpelled(text, at, skip, spelled);
    at += spelled[WIDTH];
    if (code === -1) continue;
    lastEnd = at;
    let forked = false;
    if (code === DUAL) {
      code = spelled[PRIMARY];
      let letterStarts = false;
      for (let j = spelled[LITERAL_FROM]; j < at && !letterStarts; j += 1) letterStarts = firstUnits[text.charCodeAt(j)] === 1;
      if (matching || letterStarts) {
        matching = forkReadings(text, begin, at, prepared, read, spans);
        forked = true;
      }
      if (code === -1) continue;
    }
    if (!matching && firstUnits[code] === 0) {
      read += 1;
      continue;
    }
    starts[read % longest] = begin;
    matching = false;
    for (let n = 0; n < count; n += 1) {
      const needle = needles[n];
      const readings = all[n];
      // A needle that is not being read and does not begin here stays as it is: nothing below would change it. The spellings make the needles of a token several, and a token's text runs this loop for each of them.
      if (states[n] === 0 && readings.count === 0 && needle.charCodeAt(0) !== code) continue;
      if (!forked && readings.count > 0) {
        let kept = 0;
        for (let i = 0; i < readings.count; i += 1) {
          const state = readings.states[i];
          if (needle.charCodeAt(state) !== code) continue;
          if (state + 1 === needle.length) {
            spans.push([readings.begins[i], at]);
            continue;
          }
          readings.states[kept] = state + 1;
          readings.begins[kept] = readings.begins[i];
          kept += 1;
        }
        readings.count = kept;
      }
      if (readings.count > 0) matching = true;
      const table = tables[n];
      let state = states[n];
      while (state > 0 && needle.charCodeAt(state) !== code) state = table[state - 1];
      if (needle.charCodeAt(state) === code) state += 1;
      if (state === needle.length) {
        spans.push([starts[(read - state + 1) % longest], at]);
        state = table[state - 1];
      }
      states[n] = state;
      if (state > 0) matching = true;
    }
    read += 1;
  }
  if (edges) {
    if (matching) takePrefixes(prepared, read, lastEnd, spans);
    takeLeadingSuffix(text, prepared, spans, start, stop);
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = '';
  let kept = 0;
  let [from, to] = spans[0];
  for (let i = 1; i <= spans.length; i += 1) {
    const span = spans[i];
    if (span !== undefined && span[0] < to) {
      to = Math.max(to, span[1]);
      continue;
    }
    out += text.slice(kept, from) + TOKEN_MARKER;
    kept = to;
    if (span !== undefined) [from, to] = span;
  }
  return out + text.slice(kept);
}

// `text` with the tokens `prepared` stands for taken out: what the reader finds, and then - only for a needle the reader cannot read (white space, a backslash or an ESC in it), with the other needles of its token - a literal
// search, as the Dataverse client's scrubber does it. The reader first, so that a token spelled in one piece is one marker: a literal search first would take out the parts of a token whose dots are inside a fold, and leave
// `<token>.<token>` where the reader finds the whole. `edges`: the text is a whole write (see EDGES above), read from `from`; nothing before `from` is changed, by the reader or the literal search.
function redactWith(prepared, text, edges = false, from = 0) {
  let out = text;
  if (prepared.needles.length > 0) out = takeOutSpelled(out, prepared, edges, from);
  if (prepared.literal.length === 0) return out;
  // The reader leaves the units before `from` as they were, so they are the start of `out` too.
  let rest = out.slice(from);
  for (const needle of prepared.literal) rest = rest.split(needle).join(TOKEN_MARKER);
  return from === 0 ? rest : out.slice(0, from) + rest;
}

/**
 * `text` with every token in `tokens` taken out of it - whole, by each of its parts of 24 characters or more, and by each of its other spellings (spellingsOf) - wherever the text spells it: plainly, with a fold in it, with
 * an escape in it (or a stray backslash), or printed over several lines the way `util.inspect` prints a long string, in colours or not; and the beginning of one, 24 characters or more, where the text says it was cut.
 * With `edges`, the text is read as a whole write is: a needle's beginning at its end, and a needle's end at its start, are taken out too. A text that holds none is returned as the same string. Throws a RangeError for a
 * text that holds too many ways to read a token to be checked (MAX_READINGS): a caller must then not write the text. `from` (with `edges`): where an escape the last write ended inside is finished - nothing before it is read.
 * @param {string} text
 * @param {string[]} tokens
 * @param {{ edges?: boolean, from?: number }} [options]
 * @returns {string}
 */
function redactTokens(text, tokens, { edges = false, from = 0 } = {}) {
  const prepared = prepare(Array.isArray(tokens) ? tokens : []);
  return prepared === null || typeof text !== 'string' || text === '' ? text : redactWith(prepared, text, edges === true, edges === true ? from : 0);
}

// borders, endsAtStart and unfinishedEscape are also read by contract/token-bytes.js, which masks bytes with the same tables.
module.exports = {
  MIN_TOKEN_LENGTH,
  spellingsOf,
  prepare,
  borders,
  endsAtStart,
  unfinishedEscape,
  openEscapeOf,
  finishEscape,
  redactWith,
  redactTokens, namesCredential,
  shapeSpans,
  redactShapes,
  mayHoldShape,
  mayHoldInResult,
  shapeReplacer,
  resultReplacer,
  resultReading,
  urlWithoutQuery,
  requestErrorText,
  withoutQueryStrings,
};
