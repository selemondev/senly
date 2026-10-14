import { extname, join, resolve } from "node:path";

import { studioPackageDir } from "./package-dir";
import { createStaticAssets, textAsset } from "./static";
import type { StaticAsset, StaticAssets } from "./static";

export const SHELL_BUILD_COMMAND = "bun run --cwd packages/studio build:ui";

export type ShellAssets = StaticAssets;

export const defaultShellRoot = (): string =>
	join(studioPackageDir(), "ui", "dist");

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
	shellHtml: string;
}): ShellAssets => {
	const root = resolve(input.root ?? defaultShellRoot());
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
		missing: ({ target }) =>
			extname(target) === "" || extname(target) === ".html"
				? unbuilt
				: textAsset(404, `no such asset: ${target}`),
		transformHtml: withRootBase,
	});
};
