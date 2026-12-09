'use strict';
// A number as `n.toLocaleString('en-US')` writes it, without the host's locale data: the engine may not call `toLocaleString`
// (engine/tests/strict-bundle.test.js), and the messages that moved here from scripts/lib must word their counts byte for byte as
// they did there. A plain conversion is not that: String(2e21) is '2e+21' where en-US writes '2,000,000,000,000,000,000,000', and
// String(Infinity) is 'Infinity' where en-US writes '\u221e'.
//
// What en-US does, and so what this does (engine/tests/support-en-us-number.test.js compares it with `toLocaleString('en-US')`):
//   - it starts from the shortest decimal digits that read back as the same double (those of `toExponential()`), not from the
//     double's exact binary value: 2 ** 70 is '1,180,591,620,717,411,300,000', 1.0005 (binary 1.000499999...) is '1.001';
//   - it rounds those digits half away from zero to at most 3 fraction digits and drops trailing zeros: 999.9995 is '1,000',
//     0.00049 is '0';
//   - it groups the integer digits in threes with ',';
//   - a negative number keeps its '-' even when it rounds to zero, and so does -0: '-0';
//   - NaN is 'NaN', +/-Infinity is '\u221e' / '-\u221e'.
const MAX_FRACTION_DIGITS = 3;

function enUsNumber(n) {
  if (Number.isNaN(n)) return 'NaN';
  const sign = n < 0 || Object.is(n, -0) ? '-' : '';
  const abs = Math.abs(n);
  if (abs === Infinity) return `${sign}\u221e`;
  // '1.2345e+21' -> digits '12345', exponent 21: the value is 0.12345 x 10^22, so the decimal point sits after `point` digits.
  const [mantissa, exponent] = abs.toExponential().split('e');
  let digits = mantissa.replace('.', '');
  let point = Number(exponent) + 1;
  const keep = point + MAX_FRACTION_DIGITS;
  if (keep < 0) digits = '';
  else if (digits.length > keep) {
    const up = digits[keep] >= '5';
    digits = digits.slice(0, keep);
    if (up) {
      const raised = roundUp(digits);
      if (raised.length > digits.length) point += 1;
      digits = raised;
    }
  }
  const whole = point <= 0 ? '0' : digits.slice(0, point).padEnd(point, '0');
  const fraction = (point < 0 ? '0'.repeat(-point) + digits : digits.slice(Math.max(point, 0))).replace(/0+$/, '');
  const grouped = whole.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + grouped + (fraction ? `.${fraction}` : '');
}

// '0999' -> '1000', '' -> '1', and '99' -> '100' (one digit longer: the caller moves the decimal point).
function roundUp(digits) {
  const out = digits.split('');
  let i = out.length - 1;
  while (i >= 0 && out[i] === '9') { out[i] = '0'; i -= 1; }
  if (i < 0) return `1${out.join('')}`;
  out[i] = String(Number(out[i]) + 1);
  return out.join('');
}

module.exports = { enUsNumber };
