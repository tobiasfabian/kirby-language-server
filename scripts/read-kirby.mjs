/**
 * Reads from Kirby 6's source what the server offers:
 *
 * - src/field-properties.json: the options of each field type: the properties its
 *   class, its mixins and its parents mark with `#[Prop]`, with their docblocks
 *   and defaults.
 * - src/field-methods.json: the field methods (`toFile()`, `kirbytext()` …)
 *   from the `FieldMethods` trait.
 * - src/query-classes.json: the methods and return types of the classes queries use.
 * - src/icons.json: the names of the Panel's icons, from its sprite `panel/public/img/icons.svg`.
 *
 *   node scripts/read-kirby.mjs path/to/kirby
 */

import fs from 'node:fs';
import path from 'node:path';

const kirby = process.argv[2];

if (kirby === undefined || fs.existsSync(path.join(kirby, 'src', 'Form', 'Field')) === false) {
	console.error('Usage: node scripts/read-kirby.mjs path/to/kirby (Kirby 6)');
	process.exit(1);
}

const src = path.join(kirby, 'src');
const read = (file) => fs.readFileSync(file, 'utf8');

/**
 * Splits code at commas that aren't inside brackets or strings
 * @param {string} code
 */
function splitTopLevel(code) {
	const parts = [];
	let depth = 0;
	let quote = null;
	let start = 0;

	for (let i = 0; i < code.length; i++) {
		const char = code[i];

		if (quote !== null) {
			if (char === '\\') {
				i++;
			} else if (char === quote) {
				quote = null;
			}
		} else if (char === '\'' || char === '"') {
			quote = char;
		} else if ('([{'.includes(char)) {
			depth++;
		} else if (')]}'.includes(char)) {
			depth--;
		} else if (char === ',' && depth === 0) {
			parts.push(code.slice(start, i));
			start = i + 1;
		}
	}

	parts.push(code.slice(start));

	return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/**
 * The text of a docblock without stars, tags and the code examples Kirby 6 adds
 * (```php … ```), which would end up in one line
 * @param {string} docblock
 */
function description(docblock) {
	const lines = docblock.split('\n').map((line) => line.replace(/^\s*\*\s?/, '').trim());
	const example = lines.findIndex((line) => line.startsWith('```'));

	return (example === -1 ? lines : lines.slice(0, example))
		.filter((line) => line !== '' && line.startsWith('@') === false)
		.join(' ');
}

/**
 * The file of a class or trait of Kirby\Form. A trait is looked for in Mixin/ first:
 * `Mixin\Fields` is not the class `Kirby\Form\Fields`.
 * @param {string} name
 * @param {boolean} trait
 */
function fileOf(name, trait) {
	const folders = trait ? ['Mixin', 'Field', ''] : ['Field', '', 'Mixin'];

	return folders.map((folder) => path.join(src, 'Form', folder, name + '.php')).find((file) => fs.existsSync(file)) ?? null;
}

/**
 * Reads a class or trait: its parent, traits and the props it declares
 * (properties marked `#[Prop]`)
 * @param {string} name
 * @param {boolean} [trait]
 */
function parse(name, trait = false) {
	const file = fileOf(name, trait);

	if (file === null) {
		return { parent: null, traits: [], props: [] };
	}

	const code = read(file);
	const props = [];
	const declaration = /(?:\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*)?((?:#\[(?:[^[\]]|\[[^\]]*\])*\]\s*)*)(?:protected|public)\s+(?!static\b)([^\s$(]+)\s+\$(\w+)(?:\s*=\s*([^;]+))?;/g;

	for (const [, docblock, attributes, type, prop, value] of code.matchAll(declaration)) {
		const attribute = attributes.match(/#\[Prop\b(?:\(((?:[^()]|\([^()]*\))*)\))?\]/);

		if (attribute !== null) {
			const text = docblock === undefined ? '' : description(docblock);

			props.push({
				name: prop,
				type,
				// `default:` of the attribute is only for the docs, e.g. when the property is set later
				default: value?.trim() ?? attribute[1]?.match(/\bdefault:\s*([^,]+)/)?.[1].trim(),
				description: text,
			});

			// Other names the prop can be set with: `template` and `templates` for `blueprints`
			for (const [, alias] of (attribute[1]?.match(/\baliases:\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'(\w+)'/g)) {
				props.push({ name: alias, type, description: `Alias of \`${prop}\`${text === '' ? '' : ': ' + text}` });
			}
		}
	}

	return {
		parent: code.match(/\bclass\s+\w+\s+extends\s+(\w+)/)?.[1] ?? null,
		traits: [...code.matchAll(/^\s*use\s+(?:Mixin\\)?(\w+);/gm)].map(([, trait]) => trait),
		props,
	};
}

/**
 * The options of a field class: the props of the class and its traits, then those
 * of its parents. A subclass may redeclare a prop to change its default; its
 * description is then in the parent or a mixin.
 * @param {string} name
 */
function optionsOf(name) {
	const options = new Map();

	const collect = (parsed) => {
		for (const prop of parsed.props) {
			const known = options.get(prop.name);

			options.set(prop.name, {
				name: prop.name,
				type: known?.type ?? prop.type,
				default: known === undefined ? prop.default : known.default ?? prop.default,
				description: known?.description || prop.description,
			});
		}

		for (const trait of parsed.traits) {
			collect(parse(trait, true));
		}
	};

	for (let current = name; current !== null;) {
		const parsed = parse(current);
		collect(parsed);
		current = parsed.parent;
	}

	// `name` is the key of the field and `type` the field type itself
	return [...options.values()]
		.filter((option) => option.name !== 'name' && option.name !== 'type')
		.map((option) => {
			const value = option.default?.replace(/^'(.*)'$/s, '$1');

			return {
				name: option.name,
				type: option.type,
				...(value === undefined || value === 'null' ? {} : { default: value }),
				...(option.description ? { description: option.description } : {}),
			};
		});
}

// Field types and their classes, from Core::fields()
const core = read(path.join(src, 'Cms', 'Core.php'));
const body = core.slice(core.indexOf('function fields()'));
const types = [...body.slice(0, body.indexOf('];')).matchAll(/'([\w-]+)'\s*=>\s*(\w+)::class/g)];

const version = JSON.parse(read(path.join(kirby, 'composer.json'))).version;

/**
 * Writes a JSON file to src/
 * @param {string} name
 * @param {any} data
 */
function write(name, data) {
	fs.writeFileSync(new URL(`../src/${name}`, import.meta.url), JSON.stringify(data, null, '\t') + '\n');
}

const fields = Object.fromEntries(types.map(([, type, name]) => [type, optionsOf(name)]));
write('field-properties.json', { kirby: version, fields });
console.log(`Wrote ${Object.keys(fields).length} field types of Kirby ${version} to src/field-properties.json`);

// Field methods: the public methods of the FieldMethods trait
const trait = read(path.join(src, 'Content', 'FieldMethods.php'));
const methods = [];

for (const match of trait.matchAll(/(?:\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*)?public\s+function\s+(\w+)\s*\(/g)) {
	const open = match.index + match[0].length - 1;
	let depth = 0;
	let close = open;

	for (let i = open, quote = null; i < trait.length; i++) {
		const char = trait[i];

		if (quote !== null) {
			quote = char === '\\' ? (i++, quote) : char === quote ? null : quote;
		} else if (char === '\'' || char === '"') {
			quote = char;
		} else if (char === '(' && ++depth) {
			continue;
		} else if (char === ')' && --depth === 0) {
			close = i;
			break;
		}
	}

	const returns = trait.slice(close + 1).match(/^\s*:\s*([\w\\|?]+)/)?.[1];

	// Aliases only say `@see self::toBool()`
	const alias = match[1]?.match(/@see\s+self::(\w+)\(\)/)?.[1];
	const text = alias === undefined ? (match[1] === undefined ? '' : description(match[1])) : `Alias of ${alias}()`;

	if (match[2].startsWith('__') === false) {
		methods.push({
			name: match[2],
			params: splitTopLevel(trait.slice(open + 1, close)).join(', '),
			...(returns === undefined ? {} : { returns }),
			...(text === '' ? {} : { description: text }),
		});
	}
}

write('field-methods.json', { kirby: version, methods });
console.log(`Wrote ${methods.length} field methods of Kirby ${version} to src/field-methods.json`);

// Query classes: the public methods of the classes a query walks through, with what they return
const QUERY_CLASSES = {
	App: 'Kirby\\Cms\\App',
	Site: 'Kirby\\Cms\\Site',
	Page: 'Kirby\\Cms\\Page',
	Pages: 'Kirby\\Cms\\Pages',
	File: 'Kirby\\Cms\\File',
	Files: 'Kirby\\Cms\\Files',
	User: 'Kirby\\Cms\\User',
	Users: 'Kirby\\Cms\\Users',
	Field: 'Kirby\\Content\\Field',
	Structure: 'Kirby\\Cms\\Structure',
	StructureObject: 'Kirby\\Cms\\StructureObject',
	Blocks: 'Kirby\\Cms\\Blocks',
	Block: 'Kirby\\Cms\\Block',
	Layouts: 'Kirby\\Cms\\Layouts',
	Layout: 'Kirby\\Cms\\Layout',
};

// What the entries of a collection are (its TValue)
const ITEMS = { Pages: 'Page', Files: 'File', Users: 'User', Structure: 'StructureObject', Blocks: 'Block', Layouts: 'Layout' };

// Classes that pass unknown methods on with __call: a file to its image (`file.dimensions`)
const PROXIES = { File: 'Kirby\\Image\\Image' };

/**
 * Reads a PHP class or trait by its full name: its parent, traits and public methods
 * @param {string} fqn
 */
function parseClass(fqn) {
	const file = path.join(src, fqn.replace(/^Kirby\\/, '').split('\\').join('/') + '.php');

	if (fs.existsSync(file) === false) {
		return null;
	}

	const code = read(file);
	const namespace = code.match(/^namespace\s+([\w\\]+);/m)?.[1] ?? '';
	const imports = Object.fromEntries([...code.matchAll(/^use\s+([\w\\]+)(?:\s+as\s+(\w+))?;/gm)].map(([, name, alias]) => [alias ?? name.split('\\').pop(), name]));
	const resolve = (name) => name.startsWith('\\') ? name.slice(1) : imports[name.split('\\')[0]] !== undefined ? [imports[name.split('\\')[0]], ...name.split('\\').slice(1)].join('\\') : namespace + '\\' + name;
	const declaration = code.match(/^(?:abstract |final |readonly )*(?:class|trait)\s+\w+(?:\s+extends\s+([\w\\]+))?/m);
	const methods = [];

	for (const match of code.matchAll(/(?:\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*)?(?:#\[[^\]]*\]\s*)*public\s+(static\s+)?function\s+(\w+)\s*\(/g)) {
		if (match[2] !== undefined || match[3].startsWith('__')) {
			continue;
		}

		const open = match.index + match[0].length - 1;
		let close = open;

		for (let i = open, depth = 0, quote = null; i < code.length; i++) {
			const char = code[i];

			if (quote !== null) {
				quote = char === '\\' ? (i++, quote) : char === quote ? null : quote;
			} else if (char === '\'' || char === '"') {
				quote = char;
			} else if (char === '(') {
				depth++;
			} else if (char === ')' && --depth === 0) {
				close = i;
				break;
			}
		}

		methods.push({
			name: match[3],
			params: splitTopLevel(code.slice(open + 1, close)).join(', '),
			native: code.slice(close + 1).match(/^\s*:\s*([\w\\|?]+)/)?.[1],
			doc: match[1]?.match(/@return\s+(\S+)/)?.[1],
			description: match[1] === undefined ? '' : description(match[1]),
			file: path.relative(kirby, file).split(path.sep).join('/'),
			resolve,
		});
	}

	return {
		parent: declaration?.[1] === undefined ? null : resolve(declaration[1]),
		traits: [...code.matchAll(/^\tuse\s+([\w\\, ]+);/gm)].flatMap(([, list]) => list.split(',').map((name) => resolve(name.trim()))),
		methods,
	};
}

/**
 * The public methods of a query class, its own first, then those of its traits and parents
 * @param {string} key e.g. `Pages`
 */
function queryMethods(key) {
	const methods = new Map();
	const byFqn = Object.fromEntries(Object.entries(QUERY_CLASSES).map(([name, fqn]) => [fqn, name]));

	// The type a method returns, as a query class if it is one
	const typeOf = (method) => {
		const types = (method.doc ?? method.native ?? '').split('|').map((type) => type.replace(/^\?/, '').replace(/<.*$/, '')).filter((type) => type !== '' && type !== 'null' && type !== 'false');
		const type = types[0];

		if (type === undefined) {
			return null;
		}

		if (['static', 'self', '$this'].includes(type) === true) {
			return key;
		}

		if (type === 'TValue') {
			return ITEMS[key] ?? null;
		}

		return /^[A-Z\\]/.test(type) ? byFqn[method.resolve(type)] ?? null : null;
	};

	const walk = (fqn, seen = new Set()) => {
		const parsed = seen.has(fqn) ? null : parseClass(fqn);

		if (parsed === null) {
			return;
		}

		seen.add(fqn);

		for (const method of parsed.methods) {
			if (methods.has(method.name) === false) {
				const returns = method.doc ?? method.native;
				methods.set(method.name, {
					name: method.name,
					params: method.params,
					...(returns === undefined ? {} : { returns }),
					type: typeOf(method),
					...(method.description === '' ? {} : { description: method.description }),
					file: method.file,
				});
			}
		}

		parsed.traits.forEach((trait) => walk(trait, seen));

		if (parsed.parent !== null) {
			walk(parsed.parent, seen);
		}
	};

	walk(QUERY_CLASSES[key]);

	if (PROXIES[key] !== undefined) {
		walk(PROXIES[key]);
	}

	return [...methods.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const classes = Object.fromEntries(Object.keys(QUERY_CLASSES).map((key) => [key, queryMethods(key)]));
write('query-classes.json', { kirby: version, items: ITEMS, classes });
console.log(`Wrote ${Object.keys(classes).length} query classes of Kirby ${version} to src/query-classes.json`);

// Icons of the Panel: the symbols of its sprite (`dist` in a release, `public` in the repository)
const sprite = ['public', 'dist'].map((folder) => path.join(kirby, 'panel', folder, 'img', 'icons.svg')).find((file) => fs.existsSync(file));
const icons = [...read(sprite).matchAll(/<symbol\b[^>]*\bid="icon-([\w-]+)"/g)].map(([, name]) => name);
write('icons.json', { kirby: version, icons });
console.log(`Wrote ${icons.length} icons of Kirby ${version} to src/icons.json`);
