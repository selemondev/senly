/**
 * Static hosting for the Studio shell's built bundle — the offline half of
 * "one build, two deployments". The same `packages/studio/ui` build that the
 * hosted origin serves is served here from the connector's own loopback
 * origin, so a local install needs no network and no second server.
 *
 * Like `/reference/**`, these routes sit OUTSIDE the pairing guard: a browser
 * fetching the document, its scripts and its stylesheets cannot attach
 * `x-studio-token`, so a token check here would only mean "the shell never
 * loads". The bundle is the same public asset every install ships; the guard
 * stays on `/api/studio/**`, which is what exposes instance data.
 */
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createStaticAssets, textAsset } from "./static";
import type { StaticAsset, StaticAssets } from "./static";

/** The command that produces the bundle this module serves. */
export const SHELL_BUILD_COMMAND = "bun run --cwd packages/studio build:ui";

/** The mount hosting the shell at the connector's root. */
export type ShellAssets = StaticAssets;

/**
 * `packages/studio/ui/dist`, resolved relative to THIS module rather than the
 * cwd: the connector is launched from the user's project directory, which is
 * never where studio's own bundle lives.
 */
export const defaultShellRoot = (): string =>
	resolve(fileURLToPath(new URL("../../ui/dist", import.meta.url)));

/**
 * The bundle is built with vite's `base: "./"` so one build can also be
 * served from a hosted subpath. Relative urls resolve against the *document's*
 * path though, so `/customers/123` would look for its scripts under
 * `/customers/assets/…`. A `<base>` pins them to the root the connector
 * actually serves from, which is what makes deep client routes survive a
 * reload.
 */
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
	/** Bundle root; defaults to {@link defaultShellRoot}. */
	root?: string | undefined;
	/**
	 * The page served while no bundle exists. The connector passes its
	 * environment-banner shell, so an unbuilt install still gets a page that
	 * proves the connection instead of a blank 404.
	 */
	shellHtml: string;
}): ShellAssets => {
	const root = resolve(input.root ?? defaultShellRoot());
	// The environment-banner page, plus the one line a developer needs to turn
	// it into the real shell. Rendered once at boot rather than per request:
	// the banner is fixed for the life of the connector.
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
		// A document request with no bundle behind it gets the banner page;
		// an asset request gets a 404, because html under a `.js` url is a
		// mime error the browser reports instead of the real problem.
		missing: ({ target }) =>
			extname(target) === "" || extname(target) === ".html"
				? unbuilt
				: textAsset(404, `no such asset: ${target}`),
		transformHtml: withRootBase,
	});
};
