import { resolve } from "node:path";

import {
	transformerTwoslash,
	type TransformerTwoslashOptions,
} from "fumadocs-twoslash";
import type { ShikiTransformer } from "shiki";

const SNIPPETS_DIR = resolve("snippets").replaceAll("\\", "/");
const UI_NODE_MODULES = resolve("../../packages/ui/node_modules").replaceAll(
	"\\",
	"/",
);
const PACKAGES_DIR = resolve("../../packages").replaceAll("\\", "/");

const SNIPPET_RELATIVE_FILES: readonly { path: string; module: string }[] = [
	{ path: "auth.ts", module: "auth" },
	{ path: "billing.ts", module: "billing" },
	{ path: "db.ts", module: "db" },
	{ path: "../billing.ts", module: "billing" },
	{ path: "../lib/billing.ts", module: "billing" },
	{ path: "../lib/billing.server.ts", module: "billing" },
	{ path: "../src/billing.ts", module: "billing" },
	{ path: "../src/db.ts", module: "db" },
	{ path: "../utils/billing.ts", module: "billing" },
	{ path: "../../billing.ts", module: "billing" },
	{ path: "../../lib/billing.ts", module: "billing" },
	{ path: "../../utils/billing.ts", module: "billing" },
	{ path: "../../../lib/billing.ts", module: "billing" },
	{ path: "../../../../lib/billing.ts", module: "billing" },
];

type ExtraFiles = NonNullable<
	NonNullable<TransformerTwoslashOptions["twoslashOptions"]>["extraFiles"]
>;

function snippetFiles(): ExtraFiles {
	const files: ExtraFiles = {
		"senly-globals.d.ts": [
			"declare global {",
			`\tconst billing: typeof import("${SNIPPETS_DIR}/billing").billing;`,
			`\tconst pool: typeof import("${SNIPPETS_DIR}/db").pool;`,
			`\tconst redis: typeof import("${SNIPPETS_DIR}/db").redis;`,
			'\tconst createSenly: typeof import("@senly/core").createSenly;',
			'\tconst ioRedisAdapter: typeof import("@senly/redis/ioredis-adapter").ioRedisAdapter;',
			"\tfunction $state<T>(initial: T): T;",
			"\tfunction $derived<T>(expr: T): T;",
			"\tfunction $props<T = Record<string, unknown>>(): T;",
			"\tfunction $bindable<T>(fallback?: T): T;",
			"\tfunction $effect(fn: () => void | (() => void)): void;",
			"\tfunction defineProps<T>(): T;",
			"\tfunction withDefaults<T, D extends Partial<T>>(props: T, defaults: D): T;",
			"}",
			"export {};",
			"",
		].join("\n"),
	};
	for (const entry of SNIPPET_RELATIVE_FILES) {
		files[entry.path] = `export * from "${SNIPPETS_DIR}/${entry.module}";`;
	}
	return files;
}

const ANY_TYPE = /(?<!["'])\bany\b(?!["'])/;
const VUE_COMPONENT_TYPE = /\b(?:DefineComponent|FunctionalComponent)\b/;

export const twoslashOptions: TransformerTwoslashOptions = {
	explicitTrigger: false,
	langs: ["ts", "tsx"],
	throws: false,
	twoslashOptions: {
		handbookOptions: { noErrors: true },
		compilerOptions: {
			lib: ["es2023", "dom", "dom.iterable"],
			jsx: "react-jsx",
			types: ["node"],
			paths: {
				"@/*": [`${SNIPPETS_DIR}/*`],
				"@/lib/*": [`${SNIPPETS_DIR}/*`],
				"~/*": [`${SNIPPETS_DIR}/*`],
				"~/lib/*": [`${SNIPPETS_DIR}/*`],
				"$lib/server/*": [`${SNIPPETS_DIR}/*`],
				"~~/server/utils/*": [`${SNIPPETS_DIR}/*`],
				recharts: [`${UI_NODE_MODULES}/recharts/types/index.d.ts`],
				vue: [`${UI_NODE_MODULES}/vue/dist/vue.d.ts`],
				"reka-ui": [`${UI_NODE_MODULES}/reka-ui/dist/index.d.ts`],
				svelte: [`${UI_NODE_MODULES}/svelte/types/index.d.ts`],
				"svelte/*": [`${UI_NODE_MODULES}/svelte/types/*`],
				"bits-ui": [`${UI_NODE_MODULES}/bits-ui/dist/index.d.ts`],
				"@senly/ui/vue/*": [`${PACKAGES_DIR}/ui/dist/vue/*.d.ts`],
				"@senly/vue": [`${PACKAGES_DIR}/vue/dist/index.d.ts`],
				"@senly/svelte": [`${PACKAGES_DIR}/svelte/dist/index.d.ts`],
			},
		},
		extraFiles: snippetFiles(),
		filterNode: (node) =>
			node.type !== "hover" ||
			!ANY_TYPE.test(node.text) ||
			VUE_COMPONENT_TYPE.test(node.text),
	},
	rendererRich: {
		processHoverInfo: (hover) =>
			hover.replace(/(: TableBuilder)<[\s\S]*>/, "$1<…>"),
	},
};

const SHARED_TWOSLASH_KEY = Symbol.for("senly.docs.sharedTwoslash");

export function getSharedTwoslashTransformer(): ShikiTransformer {
	// SAFETY: globalThis holds one shared Shiki Twoslash transformer so Vite RSC/SSR reloads reuse a single tsc daemon.
	const store = globalThis as Record<symbol, ShikiTransformer | undefined>;
	store[SHARED_TWOSLASH_KEY] ??= createTwoslashTransformer();
	return store[SHARED_TWOSLASH_KEY];
}

const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/;

type TwoslashMetaResult = {
	code: string;
	nodes: { start: number; line: number; character: number; length: number }[];
};

export function createTwoslashTransformer(
	options: TransformerTwoslashOptions = twoslashOptions,
): ShikiTransformer {
	const base = transformerTwoslash({ ...options, langs: ["ts", "tsx"] });

	return {
		...base,
		name: "senly:twoslash",
		preprocess(code, shikiOptions) {
			if (shikiOptions.meta?.__raw?.includes("notwoslash")) {
				return code;
			}
			const lang = shikiOptions.lang;
			if (lang !== "vue" && lang !== "svelte") {
				return base.preprocess?.call(this, code, shikiOptions);
			}

			const match = SCRIPT_BLOCK.exec(code);
			if (!match || match[1] === undefined) return code;

			const scriptBody = match[1];
			const fullMatchStart = match.index;
			const openTagEnd = match[0].indexOf(">") + 1;
			const startOffset = fullMatchStart + openTagEnd;
			const prefix = code.slice(0, startOffset);
			const lineOffset = prefix.split("\n").length - 1;
			const lastNewline = prefix.lastIndexOf("\n");
			const firstLineColOffset =
				lastNewline === -1 ? prefix.length : prefix.length - lastNewline - 1;

			interface ShikiTwoslashMeta {
				twoslash?: TwoslashMetaResult;
			}
			const subMeta: ShikiTwoslashMeta = {};
			const subOptions = { ...shikiOptions, lang: "ts" };
			const subCtx = Object.create(this, {
				meta: { value: subMeta, writable: true, enumerable: true },
				options: { value: subOptions, writable: true, enumerable: true },
			});

			try {
				base.preprocess?.call(subCtx, scriptBody, subOptions);
			} catch {
				return code;
			}

			const result = subMeta.twoslash;
			if (!result) return code;

			for (const node of result.nodes) {
				node.start += startOffset;
				if (node.line === 0) node.character += firstLineColOffset;
				node.line += lineOffset;
			}
			result.code = code;
			// SAFETY: shiki-twoslash reads `this.meta.twoslash` on the transformer context's meta bag.
			(this.meta as ShikiTwoslashMeta).twoslash = result;
			return code;
		},
		code(hast) {
			if (this.options.meta?.__raw?.includes("notwoslash")) {
				return;
			}
			const lang = this.options.lang;
			if (lang !== "vue" && lang !== "svelte") {
				return base.code?.call(this, hast);
			}
			const subCtx = Object.create(this, {
				options: {
					value: { ...this.options, lang: "ts" },
					writable: true,
					enumerable: true,
				},
			});
			return base.code?.call(subCtx, hast);
		},
	};
}
