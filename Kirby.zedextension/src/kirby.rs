//! Starts the Kirby language server in Zed.
//!
//! The bundled server (`server.cjs`, copied here by `npm run build`) is compiled
//! into the extension and written to the extension's work directory, then run
//! with the Node.js that Zed ships. `lsp.kirby-language-server.binary` in the
//! settings can point to another node and server instead.

use std::fs;

use zed_extension_api::{self as zed, settings::LspSettings, LanguageServerId, Result, Worktree};

const SERVER: &[u8] = include_bytes!("../server.cjs");
const SERVER_FILE: &str = "server.cjs";

struct KirbyExtension;

impl KirbyExtension {
	/// Writes the bundled server to the work directory, unless it's already there
	fn server_path(&self) -> Result<String> {
		let up_to_date = fs::read(SERVER_FILE).map(|current| current == SERVER).unwrap_or(false);

		if !up_to_date {
			fs::write(SERVER_FILE, SERVER).map_err(|error| format!("Kirby: can't write {SERVER_FILE}: {error}"))?;
		}

		let directory = std::env::current_dir().map_err(|error| error.to_string())?;
		Ok(directory.join(SERVER_FILE).to_string_lossy().into_owned())
	}
}

impl zed::Extension for KirbyExtension {
	fn new() -> Self {
		KirbyExtension
	}

	fn language_server_command(&mut self, language_server_id: &LanguageServerId, worktree: &Worktree) -> Result<zed::Command> {
		let binary = LspSettings::for_worktree(language_server_id.as_ref(), worktree)
			.ok()
			.and_then(|settings| settings.binary);

		let env = binary
			.as_ref()
			.and_then(|binary| binary.env.clone())
			.map(|env| env.into_iter().collect())
			.unwrap_or_default();

		// A node (and arguments, e.g. a server checkout) from the settings
		if let Some(path) = binary.as_ref().and_then(|binary| binary.path.clone()) {
			let args = match binary.and_then(|binary| binary.arguments) {
				Some(args) => args,
				None => vec![self.server_path()?, "--stdio".into()],
			};

			return Ok(zed::Command { command: path, args, env });
		}

		Ok(zed::Command {
			command: zed::node_binary_path()?,
			args: vec![self.server_path()?, "--stdio".into()],
			env,
		})
	}
}

zed::register_extension!(KirbyExtension);
