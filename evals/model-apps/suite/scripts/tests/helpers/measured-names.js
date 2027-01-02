'use strict';
// Pairs of names written to a live English environment and read back with `eq`: [one, the other, whether Dataverse took them as one value].
const MEASURED = [
  ['Alpha', 'ALPHA', true], ['Café', 'Cafe', true], ['Résumé', 'Re\u0301sume\u0301', true],
  ['Bravo', 'Bravo ', true], ['Charlie ', 'Charlie', true], [' Delta', 'Delta', false],
  ['Echo\u00a0', 'Echo', false], ['Foxtrot\t', 'Foxtrot', false], ['कार', 'कर', false], ['กิน', 'กน', false],
  ['ばす', 'はす', true], ['مُحَمَّد', 'محمد', false], ['йод', 'иод', false], ['ёж', 'еж', true], ['Жук', 'ЖУК', true],
  ['Straße', 'Strasse', true], ['Ｇolf', 'Golf', true], ['Æther', 'AEther', true], ['ﬁle', 'file', true],
  ['Άλφα', 'Αλφα', true], ['Việt', 'Viet', true], ['שָׁלוֹם', 'שלום', true], ['Tăng', 'Tang', true],
  ['Øre', 'Ore', true], ['Łódź', 'Lodz', true], ['Đà', 'Da', true], ['Œuvre', 'Oeuvre', true],
  ['İstanbul', 'Istanbul', true], ['ｶﾅ', 'カナ', true], ['カナ', 'かな', true], ['λόγος', 'λόγοσ', true],
  ['عـلم', 'علم', true], ['क़', 'क', true],
];
// The pair the gate's fold (dashboardNameKey) takes as one although the server keeps it apart: a Hangul syllable and the same one decomposed.
const KEPT_APART = ['\ud55c', '\u1112\u1161\u11ab', false];
module.exports = { MEASURED, KEPT_APART };
