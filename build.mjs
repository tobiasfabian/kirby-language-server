import { copyFile } from "node:fs/promises";
import esbuild from "esbuild";

const dev = process.argv.includes("--dev");
const outfile = "Kirby.novaextension/Server/server.cjs";

// The Zed extension compiles the server into its WebAssembly, so it gets a copy
const copyToZed = {
	name: "copy-to-zed",
	setup(build) {
		build.onEnd(async (result) => {
			if (result.errors.length === 0) {
				await copyFile(outfile, "Kirby.zedextension/server.cjs");
			}
		});
	},
};

// The server is bundled into the Nova extension, so it runs without node_modules
const options = {
	entryPoints: ["src/server.js"],
	outfile,
	bundle: true,
	platform: "node",
	format: "cjs",
	target: "node18",
	minify: !dev,
	sourcemap: dev,
	plugins: [copyToZed],
};

if (dev) {
	const ctx = await esbuild.context(options);
	await ctx.watch();
} else {
	await esbuild.build(options);
}
