"use client";

import { useEffect, useState } from "react";
import type { HighlighterCore } from "shiki/core";

/** A token with the colours the code theme gives it on a light and on a dark surface. */
export interface ThemedToken {
	content: string;
	light: string;
	dark: string;
}

const THEMES = { light: "github-light", dark: "github-dark" } as const;

let highlighter: Promise<HighlighterCore> | undefined;
let loaded: HighlighterCore | undefined;
const tokens = new Map<string, ThemedToken[]>();

// Fetched in the browser, outside the page's first script; every piece loads in parallel.
function load(): Promise<HighlighterCore> {
	highlighter ??= Promise.all([
		import("shiki/core"),
		import("shiki/engine/javascript"),
		import("shiki/themes/github-light.mjs"),
		import("shiki/themes/github-dark.mjs"),
		import("shiki/langs/bash.mjs"),
	])
		.then(
			([
				{ createHighlighterCore },
				{ createJavaScriptRegexEngine },
				light,
				dark,
				bash,
			]) =>
				createHighlighterCore({
					themes: [light.default, dark.default],
					langs: [bash.default],
					engine: createJavaScriptRegexEngine(),
				}),
		)
		.then((shiki) => (loaded = shiki));
	return highlighter;
}

// Starts as soon as this module runs in the browser, so the colours are usually ready by hydration.
if (!import.meta.env.SSR) void load();

function tokenize(shiki: HighlighterCore, command: string): ThemedToken[] {
	const cached = tokens.get(command);
	if (cached) return cached;
	const lines = shiki.codeToTokensWithThemes(command, {
		lang: "bash",
		themes: THEMES,
	});
	const result = lines.flat().map(({ content, variants }) => ({
		content,
		light: variants.light?.color ?? "",
		dark: variants.dark?.color ?? "",
	}));
	tokens.set(command, result);
	return result;
}

/**
 * Highlights shell commands with the code theme once Shiki has loaded; undefined until then, so callers
 * render the plain command, which has the same metrics.
 */
export function useCommandTokens():
	| ((command: string) => ThemedToken[])
	| undefined {
	// Starts empty even when Shiki is already loaded, so the first render matches the server's plain HTML.
	const [shiki, setShiki] = useState<HighlighterCore>();

	useEffect(() => {
		if (loaded) {
			setShiki(loaded);
			return;
		}
		let live = true;
		void load().then((ready) => {
			if (live) setShiki(ready);
		});
		return () => {
			live = false;
		};
	}, []);

	return shiki ? (command) => tokenize(shiki, command) : undefined;
}
