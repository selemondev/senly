/**
 * Studio CSS reads `--senly-*` tokens with no literal fallback: a light
 * literal is wrong in dark, and it hides a renamed token by painting the old
 * light value instead of failing. This suite is what the fallbacks used to
 * pretend to be — a renamed or misspelled token fails here, not on screen.
 */
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const srcDir = new URL("../src/", import.meta.url);
const tokensCss = readFileSync(
	new URL("../../../ui/src/styles/tokens.css", import.meta.url),
	"utf8",
);

const studioCss = readdirSync(srcDir, { recursive: true })
	.map(String)
	.filter((path) => path.endsWith(".css"))
	.sort()
	.map((path) => ({
		path,
		text: readFileSync(new URL(path, srcDir), "utf8").replace(
			/\/\*[\s\S]*?\*\//g,
			(comment) => comment.replace(/[^\n]/g, " "),
		),
	}));

const declaredIn = (css: string): Set<string> =>
	new Set(css.match(/--senly-[\w-]+(?=\s*:)/g) ?? []);

/**
 * Custom properties of `css` that take a dark value: declared inside a
 * dark-theme rule, or declared only as a bare `var()` alias, which re-resolves
 * against whichever theme's tokens the element inherits.
 */
const followsDark = (css: string): Set<string> => {
	const dark = new Set<string>();
	const literal = new Set<string>();
	const aliases = new Set<string>();
	for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
		const isDark = /\.dark\b|data-senly-theme="dark"/.test(selector ?? "");
		for (const [, name, value] of (body ?? "").matchAll(
			/(--senly-[\w-]+)\s*:\s*([^;]*)/g,
		)) {
			if (isDark) dark.add(name ?? "");
			else if (/^var\([^,()]*\)$/.test(value?.trim() ?? ""))
				aliases.add(name ?? "");
			else literal.add(name ?? "");
		}
	}
	for (const name of aliases) if (!literal.has(name)) dark.add(name);
	return dark;
};

const lineOf = (text: string, index: number): number =>
	text.slice(0, index).split("\n").length;

describe("studio stylesheets and the token layer", () => {
	it("finds the studio stylesheets", () => {
		expect(studioCss.map((file) => file.path)).toContain("routes/domain.css");
	});

	it("reads only tokens that are defined", () => {
		// Studio-local token families (the code palette) are declared in
		// studio CSS; everything else comes from @senly/ui/tokens.css.
		const defined = new Set([
			...declaredIn(tokensCss),
			...studioCss.flatMap((file) => [...declaredIn(file.text)]),
		]);
		const undefinedReads = studioCss.flatMap((file) =>
			[...file.text.matchAll(/var\(\s*(--senly-[\w-]+)/g)].flatMap((match) =>
				defined.has(match[1] ?? "")
					? []
					: [`${file.path}:${lineOf(file.text, match.index)} ${match[1]}`],
			),
		);
		expect(undefinedReads).toEqual([]);
	});

	it("reads every colour token from a layer that defines it for dark", () => {
		const dark = new Set([
			...followsDark(tokensCss),
			...studioCss.flatMap((file) => [...followsDark(file.text)]),
		]);
		const lightOnly = studioCss.flatMap((file) =>
			[
				...file.text.matchAll(/var\(\s*(--senly-(?:color|code)-[\w-]+)/g),
			].flatMap((match) =>
				dark.has(match[1] ?? "")
					? []
					: [`${file.path}:${lineOf(file.text, match.index)} ${match[1]}`],
			),
		);
		expect(lightOnly).toEqual([]);
	});

	it("carries no literal fallback after a token", () => {
		const fallbacks = studioCss.flatMap((file) =>
			[...file.text.matchAll(/var\(\s*(--senly-[\w-]+)\s*,/g)].map(
				(match) => `${file.path}:${lineOf(file.text, match.index)} ${match[1]}`,
			),
		);
		expect(fallbacks).toEqual([]);
	});
});
