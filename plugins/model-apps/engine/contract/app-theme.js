'use strict';
// The pure App Spec contract half of engine/features/app/app-theme.js, which re-exports these names.
// The vendored SDK's palette slots (THEME_PALETTE_SLOTS in cds-maker-sdk), stated here so the contract does not load the
// SDK bundle. The contract purity test holds this list equal to the bundle's, so an SDK update that changes it fails there.
const THEME_PALETTE_SLOTS = Object.freeze(['darker70', 'darker60', 'darker50', 'darker40', 'darker30', 'darker20', 'darker10', 'primary', 'lighter10', 'lighter20', 'lighter30', 'lighter40', 'lighter50', 'lighter60', 'lighter70', 'lighter80']);

const COLOR = /^#[0-9A-Fa-f]{6}$/;
const HEADER_FIELDS = ['background', 'foreground', 'backgroundHover', 'foregroundHover', 'backgroundPressed', 'foregroundPressed', 'backgroundSelected', 'foregroundSelected'];
const THEME_FIELDS = ['basePaletteColor', 'lockPrimary', 'vibrancy', 'hueTorsion', 'font', 'palette', 'appHeader', 'logo'];
const LOGO_FIELDS = ['webResourceName', 'tooltip'];
const KEY = 'app.theme';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPlain = (value) => isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

// Anything that is not closed JSON (an array, a class instance, a function, a non-finite number) anywhere in the theme.
// The theme has no list field, so an array is never one; this catches an object put where a value belongs and back.
function notJson(value, at, errors) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') { if (!Number.isFinite(value)) errors.push(`${at} must be a finite number`); return; }
  if (Array.isArray(value)) { errors.push(`${at} must not be a list`); return; }
  if (!isPlain(value)) { errors.push(`${at} must be plain JSON`); return; }
  for (const [key, child] of Object.entries(value)) notJson(child, `${at}.${key}`, errors);
}

// Refusals before any request. The SDK validates as well (ValidationError 'appTheme'); checking here first lets the spec
// lint name the field, and refuses `additionalAttributes`, which the SDK would pass through to the stored theme.
function validateAppTheme(theme, { path = KEY } = {}) {
  const errors = [];
  if (theme === undefined || theme === null) return { errors, warnings: [] };
  if (!isPlain(theme)) return { errors: [`${path} must be an object, or null to remove the app's theme`], warnings: [] };
  notJson(theme, path, errors);
  if (errors.length) return { errors, warnings: [] };
  const color = (value, at) => { if (typeof value !== 'string' || !COLOR.test(value)) errors.push(`${at} must be a colour like "#0F6CBD"`); };
  const only = (value, allowed, at) => Object.keys(value).filter((key) => !allowed.includes(key))
    .forEach((key) => errors.push(`${at}.${key} is not a theme field${key === 'additionalAttributes' ? ' (raw theme attributes are not supported)' : ''}`));
  only(theme, THEME_FIELDS, path);
  if (!Object.keys(theme).some((key) => THEME_FIELDS.includes(key))) errors.push(`${path} names no theme field; use null to remove the app's theme`);
  if (theme.basePaletteColor !== undefined) color(theme.basePaletteColor, `${path}.basePaletteColor`);
  if (theme.lockPrimary !== undefined && typeof theme.lockPrimary !== 'boolean') errors.push(`${path}.lockPrimary must be true or false`);
  for (const key of ['vibrancy', 'hueTorsion']) {
    if (theme[key] !== undefined && !(Number.isInteger(theme[key]) && theme[key] >= -100 && theme[key] <= 100)) errors.push(`${path}.${key} must be a whole number from -100 to 100`);
  }
  if (theme.font !== undefined && (typeof theme.font !== 'string' || !theme.font.trim())) errors.push(`${path}.font must be a font name`);
  if (theme.palette !== undefined) {
    if (!isObject(theme.palette)) errors.push(`${path}.palette must be an object of palette slots`);
    else {
      only(theme.palette, THEME_PALETTE_SLOTS, `${path}.palette`);
      for (const [slot, value] of Object.entries(theme.palette)) if (THEME_PALETTE_SLOTS.includes(slot)) color(value, `${path}.palette.${slot}`);
    }
  }
  if (theme.appHeader !== undefined) {
    if (!isObject(theme.appHeader)) errors.push(`${path}.appHeader must be an object`);
    else {
      only(theme.appHeader, HEADER_FIELDS, `${path}.appHeader`);
      if (theme.appHeader.background === undefined) errors.push(`${path}.appHeader.background is required`);
      for (const key of HEADER_FIELDS) if (theme.appHeader[key] !== undefined) color(theme.appHeader[key], `${path}.appHeader.${key}`);
    }
  }
  if (theme.logo !== undefined) {
    if (!isObject(theme.logo)) errors.push(`${path}.logo must be an object`);
    else {
      only(theme.logo, LOGO_FIELDS, `${path}.logo`);
      if (theme.logo.webResourceName === undefined && theme.logo.tooltip === undefined) errors.push(`${path}.logo needs webResourceName or tooltip`);
      const name = theme.logo.webResourceName;
      // The header logo is an image web resource of the environment, e.g. "contoso_/images/logo.svg" — never a URL:
      // the app would load it from another origin, which the SDK's logo check refuses anyway (APP_THEME_LOGO_INVALID).
      if (name !== undefined && (typeof name !== 'string' || !name.trim() || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(name))) {
        errors.push(`${path}.logo.webResourceName must name an image web resource (e.g. "contoso_/images/logo.svg"), not a URL`);
      }
      if (theme.logo.tooltip !== undefined && typeof theme.logo.tooltip !== 'string') errors.push(`${path}.logo.tooltip must be text`);
    }
  }
  return { errors, warnings: [] };
}

module.exports = {
  THEME_PALETTE_SLOTS,
  COLOR,
  HEADER_FIELDS,
  THEME_FIELDS,
  KEY,
  isObject,
  validateAppTheme,
};
