// These routes sit outside the pairing guard: a browser loading the document and its
// assets cannot attach `x-studio-token`, and the bundle is public anyway.
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createStaticAssets, textAsset } from "./static";
import type { StaticAsset, StaticAssets } from "./static";

export const SHELL_BUILD_COMMAND = "bun run --cwd packages/studio build:ui";

export type ShellAssets = StaticAssets;

/** Resolved from this module, not the cwd, because the connector runs from the user's project. */
export const defaultShellRoot = (): string =>
	resolve(fileURLToPath(new URL("../../ui/dist", import.meta.url)));

// The bundle is built with `base: "./"`, so pin a root `<base>` or deep routes load assets from the wrong path on reload.
const withRootBase = (html: string): string =>
	html.includes("<base ")
		? html
		: html.replace("<head>", '<head>\n\t\t<base href="/" />');

const escapeHtml = (value: string): string =>
	value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");

export const createShellAssets = (input: {
	root?: string | undefined;
	/** Page served while no bundle exists, so an unbuilt install still proves the connection. */
	shellHtml: string;
}): ShellAssets => {
	const root = resolve(input.root ?? defaultShellRoot());
	// Rendered once at boot because the banner is fixed for the connector's life.
	const page = input.shellHtml.replace(
		"</main>",
		[
			"\t<h2>The Studio UI has not been built.</h2>",
			`\t<p>Expected the bundle at <code>${escapeHtml(root)}</code>.</p>`,
			`\t<p>Build it with: <code>${escapeHtml(SHELL_BUILD_COMMAND)}</code></p>`,
			"</main>",
		].join("\n"),
	);
	const unbuilt: StaticAsset = {
		status: 200,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"content-length": String(Buffer.byteLength(page)),
			"cache-control": "no-store",
		},
		body: page,
	};

	return createStaticAssets({
		root,
		base: "",
		// Asset urls get a 404, because html under a `.js` url surfaces as a mime error instead.
		missing: ({ target }) =>
			extname(target) === "" || extname(target) === ".html"
				? unbuilt
				: textAsset(404, `no such asset: ${target}`),
		transformHtml: withRootBase,
	});
};
