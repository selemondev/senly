import { highlight } from "fumadocs-core/highlight";
import type { ReactNode } from "react";
import type {
	BundledLanguage,
	BundledTheme,
	ShikiTransformer,
	ThemeRegistration,
} from "shiki";

import type { CodeLang } from "./highlight";

const MAX_CACHE_ENTRIES = 128;
const cache = new Map<string, Promise<ReactNode>>();

function setCached(key: string, value: Promise<ReactNode>): void {
	if (cache.size >= MAX_CACHE_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, value);
}

function isThemeObject(
	theme: BundledTheme | ThemeRegistration,
): theme is ThemeRegistration {
	return theme instanceof Object;
}

// Trade-off: landing code showcases use plain Shiki without Twoslash popups to avoid serializing >1 MB of hidden hover markup into the initial HTML/RSC payload.
export function highlightCodeNode(
	code: string,
	lang: CodeLang,
	highlightLines: readonly number[] = [],
	theme: BundledTheme | ThemeRegistration = "github-dark",
): Promise<ReactNode> {
	const themeKey = isThemeObject(theme) ? (theme.name ?? "custom") : theme;
	const key = `${themeKey}\0${lang}\0${highlightLines.join(",")}\0${code}`;
	const cached = cache.get(key);
	if (cached) return cached;

	const transformers: ShikiTransformer[] = [
		{
			pre(node) {
				delete node.properties.tabindex;
				delete node.properties.style;
			},
			line(node, line) {
				if (highlightLines.includes(line))
					this.addClassToHast(node, "highlighted");
			},
		},
	];

	const promise = highlight(code, {
		lang: lang satisfies BundledLanguage,
		theme,
		transformers,
	});
	setCached(key, promise);
	return promise;
}
