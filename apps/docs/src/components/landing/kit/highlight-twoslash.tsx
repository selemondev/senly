import { highlight } from "fumadocs-core/highlight";
import { Popup, PopupContent, PopupTrigger } from "fumadocs-twoslash/ui";
import type { ComponentProps, ReactNode } from "react";
import type {
	BundledLanguage,
	BundledTheme,
	ShikiTransformer,
	ThemeRegistration,
} from "shiki";

import { getSharedTwoslashTransformer } from "@/lib/twoslash";

import type { CodeLang } from "./highlight";

function DarkPopupContent(props: ComponentProps<typeof PopupContent>) {
	return <PopupContent {...props} className="dark" />;
}

// SAFETY: fumadocs-twoslash Popup components accept MDX hast element props matching fumadocs highlight's component map.
const DARK_TWOSLASH_COMPONENTS = {
	Popup,
	PopupContent: DarkPopupContent,
	PopupTrigger,
} as NonNullable<Parameters<typeof highlight>[1]["components"]>;

// SAFETY: fumadocs-twoslash Popup components accept MDX hast element props matching fumadocs highlight's component map.
const LIGHT_TWOSLASH_COMPONENTS = {
	Popup,
	PopupContent,
	PopupTrigger,
} as NonNullable<Parameters<typeof highlight>[1]["components"]>;

const MAX_CACHE_ENTRIES = 128;
const cache = new Map<string, Promise<ReactNode>>();
let queue: Promise<unknown> = Promise.resolve();

function setCached(key: string, value: Promise<ReactNode>): void {
	if (cache.size >= MAX_CACHE_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, value);
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
	const next = queue.then(task, task);
	queue = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

function isThemeObject(
	theme: BundledTheme | ThemeRegistration,
): theme is ThemeRegistration {
	return theme instanceof Object;
}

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

	const useTwoslash =
		lang === "ts" || lang === "tsx" || lang === "vue" || lang === "svelte";
	const run = () => {
		const transformers: ShikiTransformer[] = [
			...(useTwoslash ? [getSharedTwoslashTransformer()] : []),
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

		const options: Parameters<typeof highlight>[1] = {
			lang: lang satisfies BundledLanguage,
			theme,
			transformers,
		};
		if (useTwoslash) {
			options.meta = { __raw: "twoslash" };
			options.components =
				isThemeObject(theme) && theme.type === "light"
					? LIGHT_TWOSLASH_COMPONENTS
					: DARK_TWOSLASH_COMPONENTS;
		}
		return highlight(code, options);
	};

	const promise = useTwoslash ? enqueue(run) : run();
	setCached(key, promise);
	return promise;
}
