/**
 * Talks to the built server over stdio, like an editor does.
 * Run `npm run build` first.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const server = fileURLToPath(new URL('../Kirby.novaextension/Server/server.cjs', import.meta.url));
const project = fileURLToPath(new URL('./fixtures/project', import.meta.url));
const template = `${project}/public/site/templates/default.php`;
const templateUri = pathToFileURL(template).href;
const text = fs.readFileSync(template, 'utf8');

let child;
let buffer = Buffer.alloc(0);
let nextId = 1;
const pending = new Map();
const notifications = [];

function send(message) {
	const body = JSON.stringify({ jsonrpc: '2.0', ...message });
	child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function request(method, params) {
	const id = nextId++;
	send({ id, method, params });

	return new Promise((resolve, reject) => {
		pending.set(id, { resolve, reject });
	});
}

function onData(chunk) {
	buffer = Buffer.concat([buffer, chunk]);

	while (true) {
		const headerEnd = buffer.indexOf('\r\n\r\n');

		if (headerEnd === -1) {
			return;
		}

		const length = Number(buffer.subarray(0, headerEnd).toString().match(/Content-Length: (\d+)/)[1]);

		if (buffer.length < headerEnd + 4 + length) {
			return;
		}

		const message = JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString());
		buffer = buffer.subarray(headerEnd + 4 + length);

		if (message.id !== undefined && pending.has(message.id)) {
			pending.get(message.id).resolve(message.result);
			pending.delete(message.id);
		} else if (message.method !== undefined) {
			notifications.push(message);
		}
	}
}

function positionOf(needle, shift = 0) {
	const offset = text.indexOf(needle) + shift;
	const lines = text.slice(0, offset).split('\n');
	return { line: lines.length - 1, character: lines.at(-1).length };
}

before(async () => {
	child = spawn(process.execPath, [server, '--stdio']);
	child.stdout.on('data', onData);

	// Fail instead of waiting forever when the server dies
	child.on('exit', (code) => pending.forEach(({ reject }) => reject(new Error(`Server exited with ${code}`))));

	await request('initialize', {
		processId: process.pid,
		rootUri: pathToFileURL(project).href,
		workspaceFolders: [{ uri: pathToFileURL(project).href, name: 'project' }],
		// As Nova sends it
		capabilities: { textDocument: { definition: { linkSupport: true } } },
	});
	send({ method: 'initialized', params: {} });
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri: templateUri, languageId: 'php', version: 1, text } } });
});

after(() => child.kill());

test('completes snippet names', async () => {
	const position = positionOf(`snippet('o-header`, `snippet('o-`.length);
	const items = await request('textDocument/completion', { textDocument: { uri: templateUri }, position });
	const labels = items.map((item) => item.label);

	assert.ok(labels.includes('m-card'));
	assert.ok(labels.includes('m-form-contact'));
	assert.ok(labels.includes('blocks/image'));

	const card = items.find((item) => item.label === 'm-card');
	assert.match(card.documentation.value, /\$size \?\?= 'medium';/);
	assert.equal(card.textEdit.range.start.character, position.character - 2);
});

test('jumps to the snippet file', async () => {
	const location = await request('textDocument/definition', {
		textDocument: { uri: templateUri },
		position: positionOf(`'m-card', [`, 2),
	});

	const [link] = location;
	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/snippets/m-card.php`);
	assert.deepEqual(link.originSelectionRange, { start: positionOf(`'m-card', [`, 1), end: positionOf(`'m-card', [`, 7) });
});

test('shows the snippet on hover', async () => {
	const hover = await request('textDocument/hover', {
		textDocument: { uri: templateUri },
		position: positionOf(`'m-form-contact'`, 2),
	});

	assert.match(hover.contents.value, /plugin site-contact/);
});

test('completes collection names', async () => {
	const position = positionOf(`collection('projects`, `collection('pro`.length);
	const items = await request('textDocument/completion', { textDocument: { uri: templateUri }, position });

	assert.deepEqual(items.map((item) => item.label).sort(), ['blog/recent', 'contact-forms', 'projects', 'team']);
	assert.match(items.find((item) => item.label === 'projects').documentation.value, /return function \(Site \$site\): Pages/);
});

test('jumps to a collection defined in a plugin', async () => {
	const location = await request('textDocument/definition', {
		textDocument: { uri: templateUri },
		position: positionOf(`'contact-forms'`, 2),
	});

	const [link] = location;
	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/plugins/site-contact/index.php`);
	assert.equal(link.targetSelectionRange.start.line, fs.readFileSync(fileURLToPath(link.targetUri), 'utf8').split('\n').findIndex((line) => line.includes(`'contact-forms'`)));
});

/**
 * Waits for the diagnostics of a document
 * @param {string} uri
 */
async function diagnosticsOf(uri) {
	for (let attempt = 0; attempt < 50; attempt++) {
		const message = notifications.findLast((notification) => notification.method === 'textDocument/publishDiagnostics' && notification.params.uri === uri);

		if (message !== undefined) {
			return message.params.diagnostics.map((diagnostic) => diagnostic.message);
		}

		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	return null;
}

test('completes translation keys with their text', async () => {
	const position = positionOf(`t('project.completed`, `t('pro`.length);
	const items = await request('textDocument/completion', { textDocument: { uri: templateUri }, position });
	const completed = items.find((item) => item.label === 'project.completed');

	assert.equal(completed.detail, 'Abgeschlossen');
	assert.match(completed.documentation.value, /- en: Completed/);
	const save = items.find((item) => item.label === 'save');
	assert.equal(save.detail, 'Save');
	assert.ok(save.sortText > completed.sortText);
});

test('jumps to the translation in the default language', async () => {
	const [link] = await request('textDocument/definition', {
		textDocument: { uri: templateUri },
		position: positionOf(`t('project.completed`, 4),
	});

	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/languages/de.php`);
	assert.equal(link.targetSelectionRange.start.line, 8);
});

test('warns about missing snippets, collections and translations', async () => {
	const messages = await diagnosticsOf(templateUri);

	assert.equal(messages.length, 10);
	assert.match(messages[0], /Snippet “head” not found/);
	assert.match(messages[1], /Snippet “m-nav-footer” not found/);
	assert.match(messages[2], /Collection “missing” not found/);
	assert.match(messages[3], /Translation “missing.key” not found/);
	assert.match(messages[4], /Translation “missing.plural” not found/);
	assert.match(messages[5], /File “assets\/images\/missing.svg” not found/);
	assert.match(messages[6], /Template “missing-template” not found\./);
	assert.deepEqual(messages.slice(7), ['Missing @var for $page (from Kirby)', 'Missing @var for $kirby (from Kirby)', 'Missing @var for $site (from Kirby)']);
});

test('checks collections in blueprint queries', async () => {
	const blueprint = `${project}/public/site/blueprints/pages/default.yml`;
	const uri = pathToFileURL(blueprint).href;

	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 1, text: fs.readFileSync(blueprint, 'utf8') } } });

	const messages = await diagnosticsOf(uri);

	assert.equal(messages.length, 1);
	assert.match(messages[0], /Collection “unknown” not found/);
});

test('completes field types in blueprints', async () => {
	const blueprint = `${project}/public/site/blueprints/pages/default.yml`;
	const uri = pathToFileURL(blueprint).href;
	const text = fs.readFileSync(blueprint, 'utf8');
	const line = text.split('\n').findIndex((row) => row.includes('type: pages'));

	const items = await request('textDocument/completion', {
		textDocument: { uri },
		position: { line, character: text.split('\n')[line].indexOf('pages') + 2 },
	});

	assert.ok(items.some((item) => item.label === 'pagelist'));
	assert.equal(items.find((item) => item.label === 'pages').detail, 'deprecated: use pagepicker');
});

test('completes the variables a snippet expects', async () => {
	const items = await request('textDocument/completion', {
		textDocument: { uri: templateUri },
		position: positionOf(`'size' => 'large'`, 3),
	});

	// $page is there anyway, like $kirby and $site
	assert.deepEqual(items.map((item) => item.label), ['size']);
	assert.equal(items[0].detail, '= \'medium\'');
	assert.equal(items[0].textEdit.newText, 'size');
});

test('completes file paths in the docroot', async () => {
	const position = positionOf(`hashedUrl('assets/css`, `hashedUrl('assets/`.length);
	const items = await request('textDocument/completion', { textDocument: { uri: templateUri }, position });

	assert.deepEqual(items.map((item) => item.label), ['css/', 'images/']);
	assert.equal(items[0].textEdit.range.start.character, position.character);

	const top = await request('textDocument/completion', { textDocument: { uri: templateUri }, position: positionOf(`hashedUrl('`, `hashedUrl('`.length) });
	assert.deepEqual(top.map((item) => item.label), ['assets/']);

	const url = await request('textDocument/completion', { textDocument: { uri: templateUri }, position: positionOf(`url('search`, `url('`.length) });
	assert.deepEqual(url.map((item) => item.label), ['assets/']);
});

test('jumps to a file in the docroot', async () => {
	const [link] = await request('textDocument/definition', {
		textDocument: { uri: templateUri },
		position: positionOf(`logo.svg`, 2),
	});

	assert.equal(fileURLToPath(link.targetUri), `${project}/public/assets/images/logo.svg`);
});

/**
 * Opens a blueprint of the fixture project
 * @param {string} name
 */
function openBlueprint(name) {
	const file = `${project}/public/site/blueprints/${name}.yml`;
	const uri = pathToFileURL(file).href;
	const text = fs.readFileSync(file, 'utf8');

	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 1, text } } });

	const position = (needle, shift = 0) => {
		const lines = text.slice(0, text.indexOf(needle) + shift).split('\n');
		return { line: lines.length - 1, character: lines.at(-1).length };
	};

	return { uri, position };
}

test('warns about blueprints that don’t exist', async () => {
	const { uri } = openBlueprint('pages/project');
	const messages = await diagnosticsOf(uri);

	assert.deepEqual(messages, [
		'Blueprint “fields/gallery” not found.',
		'Blueprint “textarea” not found. Did you mean “type: textarea”?',
		'Blueprint “tabs/missing” not found.',
	]);
});

test('completes blueprint names, the fitting folder first', async () => {
	const { uri, position } = openBlueprint('pages/project');
	const items = await request('textDocument/completion', { textDocument: { uri }, position: position('fields/cover', 'fields/'.length) });
	const sorted = items.sort((a, b) => a.sortText.localeCompare(b.sortText)).map((item) => item.label);

	assert.equal(sorted[0], 'fields/contact-form');
	assert.ok(sorted.indexOf('fields/cover') < sorted.indexOf('pages/contact'));
	assert.ok(sorted.includes('blocks/text'));
	assert.equal(items.find((item) => item.label === 'pages/contact').detail, 'plugin site-contact · site/plugins/site-contact/blueprints/pages/contact.yml');
});

test('opens the blueprint a blueprint extends', async () => {
	const { uri, position } = openBlueprint('pages/project');
	const [link] = await request('textDocument/definition', { textDocument: { uri }, position: position('tabs/seo', 3) });

	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/blueprints/tabs/seo.yml`);

	const hover = await request('textDocument/hover', { textDocument: { uri }, position: position('fields/cover', 3) });
	assert.equal(hover.contents.value, '**fields/cover** · site/blueprints/fields/cover.yml');
});

test('warns about templates that don’t exist in blueprints', async () => {
	const { uri } = openBlueprint('pages/projects');
	const messages = await diagnosticsOf(uri);

	assert.deepEqual(messages, [
		'Template “missing-change” not found.',
		'Template “missing-page” not found.',
		'File template “missing-file” has no blueprint.',
	]);
});

test('completes page and file templates in blueprints', async () => {
	const { uri, position } = openBlueprint('pages/projects');
	const pages = await request('textDocument/completion', { textDocument: { uri }, position: position('- note', 2) });
	const labels = pages.map((item) => item.label);

	for (const name of ['project', 'note', 'contact', 'default', 'projects']) {
		assert.ok(labels.includes(name), name);
	}

	assert.equal(labels.includes('image'), false);
	assert.equal(labels.includes('project.json'), false);
	assert.match(pages.find((item) => item.label === 'contact').documentation.value, /- blueprint: plugin site-contact/);

	const files = await request('textDocument/completion', { textDocument: { uri }, position: position('template: image', 'template: '.length) });
	assert.deepEqual(files.map((item) => item.label).sort(), ['default', 'image']);
});

test('opens the blueprint of a template in a blueprint', async () => {
	const { uri, position } = openBlueprint('pages/projects');
	const [link] = await request('textDocument/definition', { textDocument: { uri }, position: position('- project\n', 4) });

	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/blueprints/pages/project.yml`);
});

test('completes and opens templates in PHP', async () => {
	const items = await request('textDocument/completion', { textDocument: { uri: templateUri }, position: positionOf(`template(['project`, `template(['`.length) });
	const sorted = items.sort((a, b) => a.sortText.localeCompare(b.sortText)).map((item) => item.label);

	assert.ok(sorted.includes('note'));
	assert.ok(sorted.indexOf('note') < sorted.indexOf('image'));

	const files = await request('textDocument/completion', { textDocument: { uri: templateUri }, position: positionOf(`template('image`, `template('`.length) });
	assert.equal(files.sort((a, b) => a.sortText.localeCompare(b.sortText))[0].label, 'image');

	const [link] = await request('textDocument/definition', { textDocument: { uri: templateUri }, position: positionOf(`'note'`, 2) });
	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/templates/note.php`);
});

test('completes the options of a field', async () => {
	const { uri, position } = openBlueprint('pages/project');
	const items = await request('textDocument/completion', { textDocument: { uri }, position: position('label: Titelbild', 2) });
	const labels = items.map((item) => item.label);

	// cover extends fields/cover, a filepicker
	assert.ok(labels.includes('uploads'));
	assert.ok(labels.includes('label'));
	assert.equal(labels.includes('extends'), false);
	assert.equal(items.find((item) => item.label === 'multiple').detail, 'bool = true');
	assert.equal(items.find((item) => item.label === 'multiple').textEdit.newText, 'multiple: ');
});

/**
 * Opens a PHP file of the fixture site with the given text
 * @param {string} file relative to site/
 * @param {string} text
 */
function openPhp(file, text) {
	const uri = pathToFileURL(`${project}/public/site/${file}`).href;

	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'php', version: 1, text } } });

	const position = (needle, shift = 0) => {
		const lines = text.slice(0, text.indexOf(needle) + shift).split('\n');
		return { line: lines.length - 1, character: lines.at(-1).length };
	};

	return { uri, position };
}

test('completes the fields of the page in a controller', async () => {
	const { uri, position } = openPhp('controllers/project.php', fs.readFileSync(`${project}/public/site/controllers/project.php`, 'utf8'));
	const items = await request('textDocument/completion', { textDocument: { uri }, position: position('$page->', 7) });

	assert.deepEqual(items.filter((item) => item.kind === 5).map((item) => item.label), ['cover', 'gallery', 'intro', 'text', 'metaTitle', 'metaDescription']);
	assert.equal(items[0].detail, 'filepicker · pages/project');
	assert.equal(items[0].documentation, 'Titelbild');

	// The rest of the name after the cursor is replaced, the existing parentheses kept
	assert.equal(items[0].textEdit.newText, 'cover');
	assert.deepEqual(items[0].textEdit.range.end, position('$page->cover', 12));
});

test('completes the fields of the site, a block and pages in a snippet', async () => {
	const site = openPhp('templates/default.php', '<?= $site-> ?>');
	const siteItems = await request('textDocument/completion', { textDocument: { uri: site.uri }, position: site.position('$site->', 7) });
	// title is built in: the site always has it, no blueprint defines it
	assert.deepEqual(siteItems.map((item) => [item.label, item.textEdit.newText]), [['title', 'title()'], ['footer', 'footer()'], ['contactPage', 'contactPage()']]);

	const block = openPhp('snippets/blocks/text.php', '<?= $block->te ?>');
	const blockItems = await request('textDocument/completion', { textDocument: { uri: block.uri }, position: block.position('$block->te', 10) });
	assert.deepEqual(blockItems.map((item) => [item.label, item.detail]), [['text', 'writer · blocks/text']]);

	const snippet = openPhp('snippets/m-card.php', '<?= $page-> ?>');
	const labels = (await request('textDocument/completion', { textDocument: { uri: snippet.uri }, position: snippet.position('$page->', 7) })).map((item) => item.label);
	assert.ok(labels.includes('related'));
	assert.ok(labels.includes('cover'));
	assert.equal(labels.includes('drafts'), false);

	const other = openPhp('snippets/m-card.php', '<?= $this-> ?>');
	assert.deepEqual(await request('textDocument/completion', { textDocument: { uri: other.uri }, position: other.position('$this->', 7) }), []);
});

test('completes true, false and null for an option', async () => {
	const text = 'fields:\n  title:\n    type: text\n    translate: \n    counter: f\n    label: \n  list:\n    type: pagelist\n    create: \n';
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/options.yml`).href;
	const at = (needle) => {
		const lines = text.slice(0, text.indexOf(needle) + needle.length).split('\n');
		return { line: lines.length - 1, character: lines.at(-1).length };
	};

	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 1, text } } });

	const translate = await request('textDocument/completion', { textDocument: { uri }, position: at('translate: ') });
	assert.deepEqual(translate.map((item) => [item.label, item.detail]), [['true', 'default'], ['false', undefined]]);

	const counter = await request('textDocument/completion', { textDocument: { uri }, position: at('counter: f') });
	assert.equal(counter[0].textEdit.range.start.character, 13);

	// A string option has no literal values (null alone would fit almost every option); a label takes translation keys
	assert.equal((await request('textDocument/completion', { textDocument: { uri }, position: at('label: ') })).some((item) => item.label === 'null'), false);

	// create: takes templates or false
	const create = (await request('textDocument/completion', { textDocument: { uri }, position: at('create: ') })).map((item) => item.label);
	assert.ok(create.includes('project'));
	assert.deepEqual(create.slice(-3), ['true', 'false', 'null']);
});

test('completes methods of plugins and the page’s model', async () => {
	const { uri, position } = openPhp('templates/project.php', '<?= $page-> ?>');
	const items = await request('textDocument/completion', { textDocument: { uri }, position: position('$page->', 7) });
	const contactForm = items.find((item) => item.label === 'contactForm');
	const year = items.find((item) => item.label === 'year');

	assert.equal(contactForm.detail, '(string $name = \'default\'): ?Page · plugin site-contact · site/plugins/site-contact/index.php');
	assert.equal(contactForm.documentation, 'The contact form of the page');
	assert.equal(year.detail, '(): int · model · site/models/project.php');
	assert.equal(items.some((item) => item.label === 'secret'), false);
	assert.ok(items.find((item) => item.label === 'cover').sortText < year.sortText);
});

test('completes field methods, the fitting ones first', async () => {
	const { uri, position } = openPhp('templates/project.php', '<?= $page->cover()-> ?> <?= $page->children()-> ?>');
	const items = await request('textDocument/completion', { textDocument: { uri }, position: position('cover()->', 9) });
	const sorted = items.sort((a, b) => a.sortText.localeCompare(b.sortText)).map((item) => item.label);

	assert.deepEqual(sorted.slice(0, 2), ['toFile', 'toFiles']);
	assert.ok(sorted.includes('kirbytext'));
	assert.equal(items.find((item) => item.label === 'toPhone').detail, '(string $format = \'international\'): string · plugin site-contact · site/plugins/site-contact/index.php');
	assert.equal(items.find((item) => item.label === 'kt').documentation, 'Alias of kirbytext()');

	// Not a field: left to PHP's language server
	assert.deepEqual(await request('textDocument/completion', { textDocument: { uri }, position: position('children()->', 12) }), []);
});

test('completes, checks and opens the variables of a template’s controllers', async () => {
	const text = '<?php foreach ($navigation as $item): ?>\n<?= $item->title() ?> <?= $cover ?> <?= $missing ?>\n<?php endforeach ?>\n<?= $c';
	const { uri, position } = openPhp('templates/project.php', text);
	const items = await request('textDocument/completion', { textDocument: { uri }, position: { line: 3, character: 6 } });
	const labels = items.map((item) => item.label);

	assert.deepEqual(labels.slice(0, 2), ['$navigation', '$cover']);
	assert.ok(labels.includes('$page'));
	assert.equal(items.find((item) => item.label === '$cover').detail, '$page->cover()->toFile()');
	assert.equal(items[0].textEdit.range.start.character, 4);

	// $missing and $c are left to PHP's language server; $navigation and $cover need an @var line for it
	assert.deepEqual(await diagnosticsOf(uri), ['navigation', 'cover'].map((name) => `Missing @var for $${name} (from the controller)`));

	const [link] = await request('textDocument/definition', { textDocument: { uri }, position: position('$cover', 2) });
	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/controllers/project.php`);
	assert.equal(link.targetSelectionRange.start.line, 4);

	const hover = await request('textDocument/hover', { textDocument: { uri }, position: position('$navigation', 2) });
	assert.match(hover.contents.value, /\*\*\$navigation\*\* · site\/controllers\/site.php/);
});

test('doesn’t hint at variables of snippets or of templates it can’t follow', async () => {
	const snippet = openPhp('snippets/m-teaser.php', '<?= $title ?>');
	assert.deepEqual(await diagnosticsOf(snippet.uri), []);

	const template = openPhp('templates/extract.php', '<?php extract($data) ?><?= $page->title() ?>');
	assert.deepEqual(await diagnosticsOf(template.uri), []);
});

test('completes, checks and opens fields defined at the top and block types', async () => {
	const { uri, position } = openBlueprint('pages/article');

	assert.deepEqual(await diagnosticsOf(uri), [
		'Field “nope” isn’t defined in the top-level fields.',
		'Block type “missing-block” has no blueprint.',
		'Block type “blocks/custom-missing” has no blueprint.',
	]);

	const fields = await request('textDocument/completion', { textDocument: { uri }, position: position('- nope', 2) });
	assert.deepEqual(fields.map((item) => item.label), ['intro', 'text', 'layout']);

	const blocks = (await request('textDocument/completion', { textDocument: { uri }, position: position('- heading', 4) })).map((item) => item.label);
	assert.ok(blocks.includes('heading') && blocks.includes('gallery'));

	const [link] = await request('textDocument/definition', { textDocument: { uri }, position: position('- intro', 4) });
	assert.deepEqual([fileURLToPath(link.targetUri), link.targetSelectionRange.start.line], [`${project}/public/site/blueprints/pages/article.yml`, 3]);

	const [block] = await request('textDocument/definition', { textDocument: { uri }, position: position('- image', 4) });
	assert.equal(fileURLToPath(block.targetUri), `${project}/public/kirby/config/blocks/image/image.yml`);
});

test('doesn’t check field references in partials', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/tabs/content.yml`).href;
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 1, text: 'label: Content\nfields:\n  - intro\n' } } });
	assert.deepEqual(await diagnosticsOf(uri), []);
});

test('opens and describes methods and fields after ->', async () => {
	const text = '<?= $page->contactForm() ?> <?= $page->year() ?> <?= $page->metatitle() ?> <?= $page->cover()->toPhone() ?> <?= $page->cover()->toFile() ?> <?= $site->footer() ?> <?= $page->children() ?>';
	const { uri, position } = openPhp('templates/project.php', text);
	const open = async (needle, shift) => {
		const [link] = await request('textDocument/definition', { textDocument: { uri }, position: position(needle, shift) }) ?? [];
		return link === undefined ? null : [path.relative(`${project}/public`, fileURLToPath(link.targetUri)), link.targetSelectionRange.start.line];
	};
	const lineOf = (file, needle) => fs.readFileSync(`${project}/public/${file}`, 'utf8').split('\n').findIndex((line) => line.includes(needle));

	assert.deepEqual(await open('contactForm', 2), ['site/plugins/site-contact/index.php', lineOf('site/plugins/site-contact/index.php', `'contactForm'`)]);
	assert.deepEqual(await open('year', 2), ['site/models/project.php', lineOf('site/models/project.php', 'function year')]);
	assert.deepEqual(await open('metatitle', 2), ['site/blueprints/tabs/seo.yml', lineOf('site/blueprints/tabs/seo.yml', 'metaTitle:')]);
	assert.deepEqual(await open('cover()->toPhone', 2), ['site/blueprints/pages/project.yml', lineOf('site/blueprints/pages/project.yml', 'cover:')]);
	assert.deepEqual(await open('toPhone', 2), ['site/plugins/site-contact/index.php', lineOf('site/plugins/site-contact/index.php', `'toPhone'`)]);
	assert.deepEqual(await open('toFile', 2), ['kirby/src/Content/FieldMethods.php', lineOf('kirby/src/Content/FieldMethods.php', 'function toFile')]);
	assert.deepEqual(await open('footer', 2), ['site/blueprints/site.yml', lineOf('site/blueprints/site.yml', 'footer:')]);
	assert.equal(await open('children', 2), null);

	const method = await request('textDocument/hover', { textDocument: { uri }, position: position('contactForm', 2) });
	assert.match(method.contents.value, /contactForm\(string \$name = 'default'\): \?Page\n```\nThe contact form of the page/);

	const field = await request('textDocument/hover', { textDocument: { uri }, position: position('metatitle', 2) });
	assert.match(field.contents.value, /^\*\*metaTitle\*\* · text · pages\/project\n\nsite\/blueprints\/tabs\/seo.yml$/);
});

test('offers and checks nothing in the HTML of a template', async () => {
	const text = '<p>$page-> snippet(\'</p>\n<script>i18n.t(\'missing.in.js\'); $site->x</script>\n<?= $page-> ?>';
	const { uri, position } = openPhp('templates/project.php', text);

	assert.deepEqual(await request('textDocument/completion', { textDocument: { uri }, position: position('$page->', 7) }), []);
	assert.deepEqual(await request('textDocument/completion', { textDocument: { uri }, position: position("snippet('", 9) }), []);
	assert.ok((await request('textDocument/completion', { textDocument: { uri }, position: position('<?= $page->', 11) })).some((item) => item.label === 'cover'));
	assert.equal(await request('textDocument/hover', { textDocument: { uri }, position: position('$site->x', 2) }), null);
	assert.deepEqual(await diagnosticsOf(uri), ['Missing @var for $page (from Kirby)']);
});

test('leaves to PHP’s language server what types and docblocks tell it', async () => {
	const text = '<?php\n/** @var ProjectPage $page */\n/** @var \\Kirby\\Cms\\Site $site */\n?>\n<?= $page-> ?> <?= $site-> ?> <?= $page->cover()-> ?> <?= $page->gallery()-> ?>';
	const { uri, position } = openPhp('templates/project.php', text);
	const labels = async (needle, shift) => (await request('textDocument/completion', { textDocument: { uri }, position: position(needle, shift) })).map((item) => item.label);

	// cover is documented with @method, year is the model's own method; gallery isn't documented
	const page = await labels('$page-> ', 7);
	assert.ok(page.includes('gallery') && page.includes('contactForm'));
	assert.equal(page.includes('cover') || page.includes('year'), false);

	// contactPage is in a stub; PHP doesn't know the site's built-in title
	assert.deepEqual(await labels('$site-> ', 7), ['title', 'footer']);

	// cover() is a Field PHP knows, toPhone is in a stub: nothing left
	assert.deepEqual(await labels('cover()-> ', 9), []);
	assert.ok((await labels('gallery()-> ', 11)).includes('toFile'));
});

test('hints at @method lines of a model that are missing or stale, with quick fixes', async () => {
	const file = `${project}/public/site/models/project.php`;
	const uri = pathToFileURL(file).href;
	const text = fs.readFileSync(file, 'utf8');
	const lines = text.split('\n');
	const classLine = lines.findIndex((line) => line.startsWith('class ProjectPage'));
	const staleLine = lines.findIndex((line) => line.includes('oldField'));

	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'php', version: 1, text } } });

	assert.deepEqual(await diagnosticsOf(uri), [
		'Field “oldField” isn’t in blueprint pages/project.',
		'Missing @method for fields of blueprint pages/project: gallery, intro, text, metaDescription',
	]);

	const [add] = await request('textDocument/codeAction', { textDocument: { uri }, range: { start: { line: classLine, character: 0 }, end: { line: classLine, character: 0 } }, context: { diagnostics: [] } });
	assert.equal(add.title, 'Add @method lines for 4 fields');
	assert.deepEqual(add.edit.changes[uri], [{ range: { start: { line: staleLine + 1, character: 0 }, end: { line: staleLine + 1, character: 0 } }, newText: ['gallery', 'intro', 'text', 'metaDescription'].map((name) => ` * @method \\Kirby\\Content\\Field ${name}()\n`).join('') }]);

	const [remove] = await request('textDocument/codeAction', { textDocument: { uri }, range: { start: { line: staleLine, character: 3 }, end: { line: staleLine, character: 3 } }, context: { diagnostics: [] } });
	assert.deepEqual([remove.title, remove.edit.changes[uri][0].range], ['Remove @method line for “oldField”', { start: { line: staleLine, character: 0 }, end: { line: staleLine + 1, character: 0 } }]);
});

test('adds the missing @var lines of a template', async () => {
	const fix = async (file, text, at = '$page') => {
		const { uri, position } = openPhp(file, text);
		await diagnosticsOf(uri);
		const [action] = await request('textDocument/codeAction', { textDocument: { uri }, range: { start: position(at, 0), end: position(at, 0) }, context: { diagnostics: [] } });
		return action === undefined ? null : [action.title, action.edit.changes[uri][0]];
	};

	// A new docblock after <?php, with the model's class, Kirby's and the controller's
	const [title, edit] = await fix('templates/project.php', '<?php $x = 1 ?>\n<?= $page->title() . $site->title() . $cover . $missing ?>');
	assert.equal(title, 'Add @var lines for 3 variables');
	assert.equal(edit.newText, '\n\n/**\n * @var ProjectPage $page\n * @var \\Kirby\\Cms\\Site $site\n * @var mixed $cover\n */\n');

	// Into the docblock that has @var lines already
	const [, into] = await fix('templates/project.php', '<?php\n\n/**\n * @var ProjectPage $page\n */\n\n?>\n<?= $page->title() . $cover ?>', '$cover');
	assert.deepEqual(into, { range: { start: { line: 4, character: 0 }, end: { line: 4, character: 0 } }, newText: ' * @var mixed $cover\n' });

	// A template without PHP at the top gets a PHP block
	const [, block] = await fix('templates/default.php', '<h1><?= $page->title() ?></h1>');
	assert.equal(block.newText, '<?php\n/**\n * @var \\Kirby\\Cms\\Page $page\n */\n?>\n');
});

test('opens the @method line of a blueprint field in the model', async () => {
	const model = `${project}/public/site/models/project.php`;
	const lineOf = (needle) => fs.readFileSync(model, 'utf8').split('\n').findIndex((line) => line.includes(needle));
	const open = async (name, needle) => {
		const { uri, position } = openBlueprint(name);
		const [link] = await request('textDocument/definition', { textDocument: { uri }, position: position(needle, 2) }) ?? [];
		return link === undefined ? null : [fileURLToPath(link.targetUri), link.targetSelectionRange.start.line];
	};

	assert.deepEqual(await open('pages/project', 'cover:'), [model, lineOf('cover()')]);
	// Not from a partial: which model it belongs to isn't clear
	assert.equal(await open('tabs/seo', 'metaTitle:'), null);
	assert.equal(await open('pages/project', 'text:'), null);
});

test('opens the snippet of a block type defined right in fieldsets', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/blocks-inline.yml`).href;
	const text = 'fields:\n  text:\n    type: blocks\n    fieldsets:\n      text:\n        fields:\n          body: true\n      person:\n        fields:\n          name: true\n';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 1, text } } });

	assert.deepEqual(await diagnosticsOf(uri), []);

	// An inline definition doesn't use Kirby's blocks/text blueprint, so the snippet opens; person has none
	const at = (needle) => { const lines = text.slice(0, text.indexOf(needle) + 2).split('\n'); return { line: lines.length - 1, character: lines.at(-1).length }; };
	const [link] = await request('textDocument/definition', { textDocument: { uri }, position: at('text:\n        fields') }) ?? [];
	assert.equal(fileURLToPath(link.targetUri), `${project}/public/site/snippets/blocks/text.php`);
	assert.equal(await request('textDocument/definition', { textDocument: { uri }, position: at('person:') }), null);
});

test('completes Kirby’s query language in blueprints', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/project.yml`).href;
	const lines = [
		'query: page.',
		'query: page.children.first.',
		'query: page.cover.toFile?.',
		'query: kirby.collection("projects").',
		'info: "{{ page.',
		'query: ',
	];
	const text = lines.join('\n');
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 9, text } } });
	const labels = async (line) => (await request('textDocument/completion', { textDocument: { uri }, position: { line, character: lines[line].length } })).map((item) => item.label);

	// The page of the blueprint: its fields first, then its model's and plugins' methods, then Kirby's
	const page = await labels(0);
	assert.deepEqual(page.slice(0, 6), ['cover', 'gallery', 'intro', 'text', 'metaTitle', 'metaDescription']);
	assert.ok(page.includes('year') && page.includes('contactForm') && page.includes('children'));
	assert.equal(page.includes('delete'), false);

	assert.ok((await labels(1)).includes('blueprint'));

	// The model's year() is listed once, not also as the field year, and without brackets in the detail
	const items = await request('textDocument/completion', { textDocument: { uri }, position: { line: 0, character: lines[0].length } });
	assert.deepEqual(items.filter((item) => item.label === 'year').map((item) => item.detail), ['int · model · site/models/project.php']);
	assert.equal(items.find((item) => item.label === 'children').detail, 'Pages');
	assert.ok((await labels(2)).includes('dimensions'));
	assert.ok((await labels(3)).includes('listed'));

	// A template outside a list is the page itself
	const template = await labels(4);
	assert.ok(template.includes('cover') && template.includes('related') === false);

	assert.deepEqual(await labels(5), ['kirby', 'site', 'model', 'page', 'file', 'user', 'users', 'collection', 't']);
});

test('opens what a name in a query refers to', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/project.yml`).href;
	const text = 'query: page.cover.toFile\ninfo: "{{ page.intro }}"\nquery: page.year\nquery: page.contactForm\nquery: site.children';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 10, text } } });

	const at = (needle) => {
		const lines = text.slice(0, text.indexOf(needle) + 2).split('\n');
		return { line: lines.length - 1, character: lines.at(-1).length };
	};
	const open = async (needle) => {
		const [link] = await request('textDocument/definition', { textDocument: { uri }, position: at(needle) }) ?? [];
		return link === undefined ? null : [path.relative(`${project}/public`, fileURLToPath(link.targetUri)), link.targetSelectionRange.start.line];
	};
	const lineOf = (file, needle) => fs.readFileSync(`${project}/public/${file}`, 'utf8').split('\n').findIndex((line) => line.includes(needle));

	assert.deepEqual(await open('page.cover'), ['site/blueprints/pages/project.yml', 0]);
	assert.deepEqual(await open('cover.toFile'), ['site/blueprints/pages/project.yml', lineOf('site/blueprints/pages/project.yml', 'cover:')]);
	assert.deepEqual(await open('toFile'), ['kirby/src/Content/FieldMethods.php', lineOf('kirby/src/Content/FieldMethods.php', 'function toFile(')]);
	// A template outside a list is the page itself
	assert.deepEqual(await open('intro }}'), ['site/blueprints/pages/project.yml', lineOf('site/blueprints/pages/project.yml', 'intro:')]);
	assert.deepEqual(await open('year'), ['site/models/project.php', lineOf('site/models/project.php', 'function year')]);
	assert.deepEqual(await open('contactForm'), ['site/plugins/site-contact/index.php', lineOf('site/plugins/site-contact/index.php', `'contactForm'`)]);

	// No Kirby source for Site::children in the fixture
	assert.equal(await open('children'), null);

	const hover = await request('textDocument/hover', { textDocument: { uri }, position: at('toFile') });
	assert.match(hover.contents.value, /toFile\(\): File\|null[\s\S]*Kirby core/);
});

test('knows methods only documented with @method in a model', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/project.yml`).href;
	const text = 'query: page.pare\nquery: page.parent.\nquery: page.parent.featured';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 11, text } } });
	const lines = text.split('\n');
	const complete = async (line) => request('textDocument/completion', { textDocument: { uri }, position: { line, character: lines[line].length } });

	const parent = (await complete(0)).filter((item) => item.label === 'parent');
	assert.deepEqual(parent.map((item) => [item.detail, item.documentation]), [['ProjectsPage · @method · site/models/project.php', 'The projects page']]);

	// ProjectsPage is the model of pages/projects: its fields and methods follow
	const labels = (await complete(1)).map((item) => item.label);
	assert.ok(labels.includes('cover') && labels.includes('featured'));

	const model = `${project}/public/site/models/project.php`;
	const [link] = await request('textDocument/definition', { textDocument: { uri }, position: { line: 2, character: 'query: page.par'.length } });
	assert.deepEqual([fileURLToPath(link.targetUri), link.targetSelectionRange.start.line], [model, fs.readFileSync(model, 'utf8').split('\n').findIndex((line) => line.includes('parent()'))]);
});

test('knows the built-in title of the site', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/project.yml`).href;
	const text = 'query: site.ti\nquery: site.title';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 12, text } } });

	const items = await request('textDocument/completion', { textDocument: { uri }, position: { line: 0, character: 14 } });
	assert.equal(items.find((item) => item.label === 'title').detail, 'text · site');

	// No blueprint defines it, so there's nowhere to jump
	assert.equal(await request('textDocument/definition', { textDocument: { uri }, position: { line: 1, character: 14 } }), null);
});

test('tells the page itself from each entry in {{ }}', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/project.yml`).href;
	const lines = [
		'fields:',
		'  note:',
		'    type: info',
		'    text: "{{ page.ye',
		'  list:',
		'    type: pagelist',
		'    info: "{{ page.ye',
		'  pick:',
		'    type: select',
		'    options:',
		'      type: query',
		'      query: site.children',
		'      text: "{{ page.ye',
	];
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 13, text: lines.join('\n') } } });
	const year = async (line) => (await request('textDocument/completion', { textDocument: { uri }, position: { line, character: lines[line].length } })).find((item) => item.label === 'year')?.detail;

	// An info field shows the page itself: its model's year()
	assert.equal(await year(3), 'int · model · site/models/project.php');

	// A pagelist and options show each entry: the field year of the page blueprints
	assert.equal(await year(6), 'number · pages/project');
	assert.equal(await year(12), 'number · pages/project');
});

test('completes the themes of an info field', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/options.yml`).href;
	const text = 'fields:\n  note:\n    type: info\n    theme: ';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 2, text } } });

	const items = await request('textDocument/completion', { textDocument: { uri }, position: { line: 3, character: 11 } });
	assert.deepEqual(items.map((item) => item.label), ['info', 'positive', 'negative', 'notice', 'warning', 'passive', 'text', 'dark', 'code', 'empty', 'none']);
	assert.equal(items[0].detail, 'default');
});

test('completes the icons of the Panel', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/options.yml`).href;
	const text = 'icon: \nfields:\n  date:\n    type: date\n    icon: cal\n  icon: ';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 3, text } } });
	const complete = (line, character) => request('textDocument/completion', { textDocument: { uri }, position: { line, character } });

	const top = (await complete(0, 6)).map((item) => item.label);
	assert.ok(top.includes('page') && top.includes('kirby'));

	// The default icon of a date field is marked
	const date = await complete(4, 13);
	assert.equal(date.find((item) => item.label === 'calendar').detail, 'default');
	assert.deepEqual(date.find((item) => item.label === 'calendar').textEdit.range.start, { line: 4, character: 10 });

	// A field called icon takes a blueprint, no icon
	const field = (await complete(5, 8) ?? []).map((item) => item.label);
	assert.equal(field.includes('calendar'), false);
});

test('completes translation keys in labels', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/pages/options.yml`).href;
	const text = 'title: \nfields:\n  done:\n    label: project.';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 4, text } } });

	// The project's keys with their text in the default language, then Kirby's
	const items = await request('textDocument/completion', { textDocument: { uri }, position: { line: 3, character: 19 } });
	const completed = items.find((item) => item.label === 'project.completed');
	assert.equal(completed.detail, 'Abgeschlossen');
	assert.deepEqual(completed.textEdit.range.start, { line: 3, character: 11 });
	assert.ok(items.some((item) => item.sortText.startsWith('1')));

	const title = await request('textDocument/completion', { textDocument: { uri }, position: { line: 0, character: 7 } });
	assert.ok(title.some((item) => item.label === 'project'));
});

test('completes the options in config files', async () => {
	const uri = pathToFileURL(`${project}/public/site/config/config.localhost.php`).href;
	const lines = [
		'<?php',
		'return [',
		'\t\'debug\' => true,',
		'\t\'\',',
		'\t\'panel\' => [',
		'\t\t\'ins\',',
		'\t],',
		'\t\'site.contact\' => [\'\'],',
		'];',
	];
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'php', version: 1, text: lines.join('\n') } } });

	// The cursor before the closing quote, as editors close them
	const complete = async (line) => (await request('textDocument/completion', { textDocument: { uri }, position: { line, character: lines[line].lastIndexOf('\'') } })).map((item) => item.label);

	// Kirby's options without those already set, and the options of plugins
	const top = await complete(3);
	assert.ok(top.includes('thumbs') && top.includes('site.contact.cache'));
	assert.equal(top.includes('debug'), false);

	assert.ok((await complete(5)).includes('install'));
	assert.deepEqual(await complete(7), ['cache']);
});

test('completes the keys at the top of a field partial', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/fields/cover.yml`).href;
	const text = 'label: Cover\ntype: filepicker\nmu\nsearch: ';
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 2, text } } });

	const keys = (await request('textDocument/completion', { textDocument: { uri }, position: { line: 2, character: 2 } })).map((item) => item.label);
	assert.ok(keys.includes('multiple') && keys.includes('uploads'));
	assert.equal(keys.includes('label'), false);

	// search is typed bool in Kirby 6.0.1, so null isn't offered
	const values = await request('textDocument/completion', { textDocument: { uri }, position: { line: 3, character: 8 } });
	assert.deepEqual(values.map((item) => item.label), ['true', 'false']);
});

test('links a field type to its docs on hover', async () => {
	const uri = pathToFileURL(`${project}/public/site/blueprints/fields/cover.yml`).href;
	send({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId: 'yaml', version: 3, text: 'type: textarea\n' } } });

	const hover = await request('textDocument/hover', { textDocument: { uri }, position: { line: 0, character: 8 } });
	assert.equal(hover.contents.value, '**textarea** field · [Kirby docs](https://getkirby.com/docs/reference/panel/fields/textarea)');
});
