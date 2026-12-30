/**
 * Utility barrel — import everything from `@/utils`.
 *
 * Usage:
 *   import { formatDate, formatDateTime, formatRelative,
 *            truncate, pluralize,
 *            choiceLabel, STATUS_TONES,
 *            lookupName, formattedValue, extractSkipToken,
 *             escapeODataString, containsFilter, normalizeDataverseGuid, newId } from '@/utils';
 */

export { formatDate, formatDateTime, formatDueDate, formatRelative, formatShortTime } from './formatters';
export { truncate, pluralize } from './text';
export { choiceLabel, STATUS_TONES } from './choices';
export type { ChoiceMap, StatusTone } from './choices';
export {
	lookupName,
	formattedValue,
	extractSkipToken,
	extractSkiptoken,
	escapeODataString,
	containsFilter,
	normalizeDataverseGuid,
	newId,
} from './dataverse';
export {
	openPhone,
	openEmail,
	openMaps,
	copyToClipboard,
	shareContent,
} from './deviceActions';
export type { MapTarget } from './deviceActions';
