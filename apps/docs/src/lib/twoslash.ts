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

const SNIPPET_MODULES = ["billing", "db", "auth"] as const;
const PARENTS = ["", "../", "../../", "../../../", "../../../../"];
const FOLDERS = ["", "src/", "lib/", "utils/", "server/", "lib/server/"];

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
	for (const name of SNIPPET_MODULES) {
		const source = `export * from "${SNIPPETS_DIR}/${name}";`;
		for (const parent of PARENTS) {
			for (const folder of FOLDERS) {
				files[`${parent}${folder}${name}.ts`] = source;
				files[`${parent}${folder}${name}.server.ts`] = source;
			}
		}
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
};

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
