import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { configKeyContext, isConfigFile, optionsAt } from '../src/config.js';

test('knows which files are config files', () => {
	const site = path.join('/project', 'site');
	const file = (name) => isConfigFile(path.join(site, 'config', name), site);

	assert.equal(file('config.php'), true);
	assert.equal(file('config.example.test.php'), true);
	assert.equal(file('config.127.0.0.1.php'), true);
	assert.equal(file('env.php'), true);
	assert.equal(file('routes.php'), false);
	assert.equal(file('methods.stub.php'), false);
	assert.equal(isConfigFile(path.join(site, 'snippets', 'config.php'), site), false);
});

test('detects where a key of a config file goes', () => {
	const at = (text) => configKeyContext(text.replace('▮', ''), text.indexOf('▮'));

	assert.deepEqual(at('<?php\n\nreturn [\n\t\'deb▮\n];'), { path: [], prefix: 'deb', start: 18, present: [] });
	assert.deepEqual(at('<?php\n\nreturn [\n\t\'debug\' => true,\n\t"▮"\n];')?.present, ['debug']);

	// Nested, also with the key typed in the middle of others
	assert.deepEqual(at('<?php\nreturn [\n\t\'panel\' => [\n\t\t\'ins▮\n\t],\n\t\'x\' => 1,\n];')?.path, ['panel']);
	assert.deepEqual(at('<?php\nreturn [\n\t\'thumbs\' => [\'quality\' => 80, \'dri▮\'],\n];'), { path: ['thumbs'], prefix: 'dri', start: 47, present: ['quality'] });
	assert.equal(at('<?php\nreturn [\n\t\'deb▮ug\' => true,\n\t\'panel\' => [\'install\' => true],\n];')?.prefix, 'deb');

	// Values, list items, closures and other arrays
	assert.equal(at('<?php\nreturn [\n\t\'debug\' => \'x▮\',\n];'), null);
	assert.equal(at('<?php\nreturn [\n\t\'routes\' => [\n\t\t[\'pat▮\'],\n\t],\n];'), null);
	assert.equal(at('<?php\nreturn [\n\t\'ready\' => function () { return [\'a▮\']; },\n];'), null);
	assert.equal(at('<?php\n$x = [\'a▮\'];\nreturn [];'), null);
	assert.equal(at('<?php\necho \'deb▮\';'), null);
});

test('knows Kirby’s options and those of their arrays', () => {
	assert.equal(optionsAt([]).debug.type, 'bool');
	assert.ok('install' in optionsAt(['panel']));
	assert.equal(optionsAt(['debug']), null);
	assert.equal(optionsAt(['nothing']), null);
});
