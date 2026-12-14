/**
 * Kirby's config files (`site/config/config.php`, `config.{host}.php`, `env.php`):
 * where an option's key goes, and the options to offer there.
 */

import path from 'node:path';
import options from './config-options.js';
import { arrayEntries, closingBracket, returnedArray, skipToken, withoutComments } from './php.js';

const OPEN = new Set(['[', '(', '{']);

/**
 * @typedef {object} ConfigOption
 * @property {string} [docs] the slug of its page in the docs (top-level options only)
 * @property {string} [type]
 * @property {string} [default]
 * @property {string} [description]
 * @property {string} [deprecated] what to use instead
 * @property {Record<string, ConfigOption>} [options] its own options
 */

/**
 * Whether a file is one Kirby reads its options from: `config.php`, `config.{host}.php`
 * (also `config.{server address}.php`) and `env.php`, right in the config folder
 * @param {string} file
 * @param {string} site the `site` folder
 */
export function isConfigFile(file, site) {
	return path.dirname(file) === path.join(site, 'config') && /^(?:config(?:\..+)?|env)\.php$/.test(path.basename(file));
}

/**
 * Whether `offset` is inside a bracket that opens at this level of the array at `index`,
 * but isn't the value of a key: a list item (`'routes' => [[…]]`), a function's body …
 * @param {string} code
 * @param {number} index position of `[`
 * @param {number} offset
 */
function inUnkeyed(code, index, offset) {
	for (let i = index + 1; i < offset;) {
		if (OPEN.has(code[i]) === true) {
			const close = closingBracket(code, i);

			if (close >= offset) {
				return true;
			}

			i = close + 1;
		} else {
			i = skipToken(code, i);
		}
	}

	return false;
}

/**
 * If the cursor is in a key of the array a config file returns (`'deb▮'`, also
 * nested: `'panel' => ['ins▮'`), returns the keys of the arrays around it, the part
 * typed so far, where it starts and the keys the array already has.
 * A key in a value (`'debug' => 'x▮'`) isn't one.
 * @param {string} code the whole file
 * @param {number} offset
 * @returns {{ path: string[], prefix: string, start: number, present: string[] } | null}
 */
export function configKeyContext(code, offset) {
	const typed = code.slice(0, offset).match(/(['"])([\w./-]*)$/);

	if (typed === null) {
		return null;
	}

	// A key comes right after `[` or `,`
	const quote = offset - typed[0].length;
	const before = withoutComments(code.slice(0, quote)).trimEnd();

	if (before.endsWith('[') === false && before.endsWith(',') === false) {
		return null;
	}

	// Without the key being typed (it may not be closed yet), what's around it is complete
	const rest = code.slice(offset);
	const closed = rest.match(new RegExp(`^[\\w./-]*${typed[1]}`));
	const text = code.slice(0, quote) + rest.slice(closed === null ? 0 : closed[0].length);
	const path = [];
	let index = returnedArray(text);

	if (index === -1 || quote <= index || quote > closingBracket(text, index)) {
		return null;
	}

	for (;;) {
		const entry = arrayEntries(text, index).find(({ valueStart, valueEnd }) => quote > valueStart && quote <= valueEnd);

		if (entry === undefined) {
			break;
		}

		// In a value that isn't an array: a closure, a string …
		if (text[entry.valueStart] !== '[' || quote > closingBracket(text, entry.valueStart)) {
			return null;
		}

		path.push(entry.key);
		index = entry.valueStart;
	}

	if (inUnkeyed(text, index, quote) === true) {
		return null;
	}

	return { path, prefix: typed[2], start: offset - typed[2].length, present: arrayEntries(text, index).map(({ key }) => key) };
}

/**
 * Kirby's options
 * @returns {Record<string, ConfigOption>}
 */
export function kirbyOptions() {
	return options;
}

/**
 * The options that go into the array at `keys`: Kirby's own at the top, those of
 * `'panel' => [` inside it. Kirby's options aren't read with dots (`'panel.install'`),
 * only plugin options are.
 * @param {string[]} keys
 * @returns {Record<string, ConfigOption> | null}
 */
export function optionsAt(keys) {
	/** @type {Record<string, ConfigOption> | undefined} */
	let level = options;

	for (const key of keys) {
		level = level?.[key]?.options;
	}

	return level ?? null;
}
