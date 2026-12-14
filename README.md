# Kirby Language Server

A [language server](https://microsoft.github.io/language-server-protocol/) for [Kirby CMS](https://getkirby.com) 6 projects, with an extension for [Nova](https://nova.app).

In PHP files:

- **Snippets, collections and translations**: completion of every snippet, collection or translation key in `snippet('…')`, `collection('…')` and `t('…')`/`tt('…')`/`tc('…')` (also `kirby.collection("…")` in blueprint queries):
	- snippets from `site/snippets`, plugins, the config and Kirby's block snippets, with the variables they expect
	- collections from `site/collections`, plugins and `'extensions'` in the config, with their signature
	- translation keys from `site/languages`, plugins and the config, then Kirby's own from `kirby/i18n/translations`, with their text in each language
- **Snippet variables**: in `snippet('m-card', ['…` the keys the snippet expects, with type and default. Not `$page`, `$site`, `$kirby` and `$pages`, which every snippet has anyway, nor `$slot`/`$slots`, which can't be passed.
- **File paths** in `hashedUrl('…')`, `asset('…')`, `svg('…')`, `css('…')`, `js('…')` and `url('assets/…')`: the files and folders in the docroot (the folder of Kirby's `index.php`). URLs, `@auto` and files in `media/` aren't checked.
- **Template names** in `->template('…')`, `->notTemplate('…')`, `->changeTemplate('…')` and `filterBy('template', …)`
- **Field names** after `$page->`, `$site->`, `$block->` and `$this->` (in a model): the fields of the blueprint that store content (from tabs, columns, groups and what they extend; no lists or info fields), inserted as `name()`. `$page` in a template, controller or model is the page of that template (`pages/default` without a blueprint of its own), `$block` in `snippets/blocks/<type>.php` that block, `$site` the site. In other snippets `$page` offers the fields of all page blueprints.
- **Methods** after `$page->`, `$site->` and `$block->`: those plugins and the config register (`pageMethods`, `siteMethods`, `blockMethods`) with their signature and docblock, and in a template or controller the methods of the page's model (`site/models` or a plugin's `pageModels`). PHP's own language server knows neither, which is why projects keep `*-methods.stub.php` files.
- **Field methods** after a field, `$page->cover()->`: Kirby's field methods, those that fit the field's type first (`toFile()` for a `filepicker`, `toBlocks()` for `blocks` …), and those of plugins and the config (`fieldMethods`)
- **Config options** in `site/config/config.php`, `config.{host}.php` and `env.php`: at a key of the returned array, Kirby 6's options (`debug`, `panel`, `thumbs` …) and in their arrays their own (`'panel' => ['install'`), with type, default, description and a link to the docs; and the options plugins register, as `'vendor.name.option'` or in `'vendor.name' => [`. Keys already set are left out. Kirby's options are listed in `src/config-options.js` from the docs.
- **Controller variables** in templates: after `$`, what the template's controllers return (the `site` controller, then the template's own; for `project.json.php` the `project.json` controller if there is one), and Kirby's `$page`, `$site`, `$kirby`, `$pages`. Hover and Jump to Definition lead to the controller.

In blueprints (`src/blueprints.js`):

- **`type:`**: Kirby 6 field types, with `pages`, `files` and `users` as deprecated aliases; hover links a type to its docs
- **Field options**: at a key of a field (also at the top of a field partial like `fields/writer.yml`), the options of its type (from `type`, what it `extends`, or its name), with type, default and description, without those it already has. They are read from Kirby 6's field classes into `src/field-properties.json`. In the value of a boolean option, `true`, `false` and (if it may be empty) `null`, the default marked; for `theme` of an `info` field its themes (listed in `src/blueprints.js` from the docs).
- **Icons**: `icon: ` (of a field, tab, section, fieldset, `image` or an option of `toggles`) offers the Panel's icons, read from Kirby 6's icon sprite into `src/icons.json`; the default of the field's type is marked (`calendar` for a `date` field).
- **Translation keys** in `label`, `title`, `help`, `placeholder`, `before`, `after`, `empty`, `text` and `info`, and as `"*"` of a language map (`label: { "*": … }`): Kirby 6 looks a string up as a translation key first, so the keys of the project (with their text) and then Kirby's are offered. Not for a field called `label`, nor once the value has spaces.
- **`extends:`** and the shorthand `seo: fields/seo` in `fields`, `tabs` and `sections`: the blueprints from `site/blueprints`, plugins, the config and Kirby, those of the fitting folder first
- **Template names** in `template`, `templates`, `templatesIgnore` and `create` of a `pagelist`, `template` of a `filelist`, `uploads` of a `filepicker` or `textarea`, and `options: changeTemplate`
- **Field references** (Kirby 6): in a list of `fields` in tabs and columns, the fields defined at the top of the blueprint. Jump to Definition leads to the definition.
- **Block types** in `fieldsets` of blocks and layout fields: the `blocks/*` blueprints of the project and Kirby
- **Query language** in `query:`, `parent:`, `fetch:` and in `{{ … }}`/`{< … >}`: at the start `kirby`, `site`, `model`, `page`, `file`, `user` …, then along the chain (`page.children.first.`, `page.cover.toFile?.`, `kirby.collection("projects").`) what each step returns: the fields from the blueprint first (the blueprint's own page and its model; in a template below `options:` or of a list or picker field, which shows each entry, the fields of all blueprints of its kind), then the methods of plugins, the config and the model, then Kirby's. Methods only documented in a model (`@method ProjectsPage parent()`) count, too, and a model class as return type is a page with that model's blueprint (`page.parent.` offers the fields of `pages/projects`). Methods that change content (`update`, `delete` …) are left out. The methods and their return types are read from Kirby 6's source into `src/query-classes.json`. Jump to Definition and hover work on each name: a root opens its blueprint, a field its key in the blueprint, a method of a plugin, the config or the model its code, and Kirby's own methods their line in the project's `kirby` folder.

For all of them:

- **Only in PHP code**: in a PHP file, the server only completes, describes and checks its PHP code (between `<?php`/`<?=` and `?>`), not the HTML, CSS or JavaScript around it.
- **PHP's language server first**: where a file tells PHP the class of `$page`, `$site`, `$block` or `$this` (`/** @var ProjectPage $page */`, a typed parameter like `function (ProjectPage $page)`, the class of a model), the server leaves out what PHP already knows from it: fields documented with `@method`, the model's own methods, methods documented in `*.stub.php` files, and after a documented field Kirby's field methods. What's left is what PHP doesn't know, e.g. fields missing in the docblock.
- **`@method` lines of models**: in a model that documents fields with `@method`, a hint lists the blueprint's fields without a line, and a warning marks lines for fields the blueprint doesn't have. Each comes with a quick fix that adds or removes the lines.
- **Warnings** for names that don't exist:
	- `t('key', 'Fallback')` isn't flagged, and Kirby's own keys (`t('save')`) are known. If a plugin loads translations at runtime, missing keys are only a hint.
	- A page template exists if there's a blueprint or a template file (also from a plugin); `error` is always known. A file template without a blueprint is only a hint: Kirby falls back to `files/default`.
	- `intro: textarea` is flagged: Kirby reads it as `extends`, not as the type. If a plugin registers blueprints in a way that can't be read, missing blueprints and templates are only a hint.
	- A field reference in `fields: [intro]` must be defined at the top (checked in the blueprints of pages, files, users and the site; a partial gets them from the blueprint that uses it). A block type in `fieldsets` needs a `blocks/*` blueprint.
	- **`@var` lines in templates**: PHP's language server reports `$page`, `$site` and the controller's variables as undefined unless the template documents them with `@var`. A hint on their first use says so, and a quick fix adds the lines to the docblock at the top (or a new one): `$page` with the page's model class, Kirby's classes for the others, and `mixed` for controller variables. Undefined variables themselves are left to PHP's language server.
- **Jump to Definition** to the file (or the line of a collection defined as a closure, or of a translation key). After `->` to the method (the closure in a plugin or the config, the method in the model, Kirby's own field method in its source) or to the field's key in the blueprint, also when it's defined in a tab or partial the blueprint extends
- **Hover** with the same information as the completion

In Nova, the server offers Go to Definition and hover only in blueprints, so it never takes them from the Intelephense extension in PHP: Nova asks only the first language server started for a language. In PHP, the command **Open Referenced File** (⌃⌥⌘O) jumps instead. In blueprints, ⌘-click works on keys (a field's key leads to its `@method` line in the model); on strings like `fields/seo` Nova offers no ⌘-click, so use **Jump to Definition** from the context menu or ⌃⌥⌘O. The completion list shows the same information as the hover.

The server reads the project's files (blueprints with the [yaml](https://eemeli.org/yaml/) package); it doesn't start Kirby. It finds the `site` folder within three levels of the project root (`site/`, `public/site/` …).

## Use it in Nova

```bash
npm install
npm run build
nova extension activate Kirby.novaextension
```

`activate` opens the extension in Nova for development. Messages from the extension and the server are in **Extensions → Show Extension Console**.

The extension needs Node.js 18 or newer. It looks for `node` through the login shell (nvm and Homebrew work); a different path can be set in the extension settings.

## Use it in Zed

Zed builds extensions with Rust, installed with [rustup](https://rustup.rs).

```bash
npm install
npm run build
```

`npm run build` copies the server into `Kirby.zedextension/`, which compiles it in. Then in Zed: **zed: install dev extension** and choose `Kirby.zedextension`. After a new build, **Rebuild** the extension on the Extensions page.

The server runs with Zed's own Node.js. For PHP, add it next to PHP's language server in Zed's settings:

```json
"languages": {
	"PHP": { "language_servers": ["intelephense", "kirby-language-server", "..."] }
}
```

`"lsp": { "kirby-language-server": { "binary": { "path": "/path/to/node", "arguments": ["/path/to/server.cjs", "--stdio"] } } }` runs a different node or server, e.g. the build of `npm run dev`. Messages are in **zed: open log**.

## Develop

- `npm run dev`: rebuilds the server on every change
- `npm test`: unit tests for `src/` and a test that talks to the built server over stdio (`npm run build` first)
- `npm run lint`: ESLint
- `npm run read-kirby -- path/to/kirby`: reads the options of each field type, Kirby's field methods, the methods of the classes queries use and the Panel's icons from a Kirby 6 checkout into `src/field-properties.json`, `src/field-methods.json`, `src/query-classes.json` and `src/icons.json`

```
src/
├── blueprints.js positions in blueprints, field types and options, extends, template names
├── field-methods.json Kirby's field methods (generated)
├── field-properties.json options of each field type (generated)
├── icons.json    the Panel's icons (generated)
├── calls.js      finds snippet(), collection(), t(), template() calls and file paths
├── config.js     config files: where an option's key goes
├── config-options.js Kirby's config options, from the docs
├── php.js        reads what plugins and the config register
├── project.js    reads snippets, collections, translations, blueprints, templates, controllers, methods, models and the docroot
├── query.js      Kirby's query language: where a query is, the chain at the cursor
├── query-classes.json methods of the classes queries use (generated)
├── server.js     the language server
└── variables.js  the PHP code of a file, and variables a template uses but doesn't define
scripts/
└── read-kirby.mjs writes the field options, methods and icons from Kirby's source
Kirby.novaextension/
├── extension.json
├── Scripts/main.js   finds node and starts the server
└── Server/server.cjs the bundled server (built, not in git)
test/
```

The language server is plain LSP over stdio, so it can be used in other editors (Zed, VS Code, Neovim) with a small client.

## Ideas

The same pattern (read the project, complete, jump, warn) fits more of Kirby:

- thumb presets in `->thumb('…')` and `->srcset('…')`
- translation keys missing in some of the languages
- `option('…')`
- field types registered by plugins
- warnings for `$page->name()` that is neither a field nor a method
