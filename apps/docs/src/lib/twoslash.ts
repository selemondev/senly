import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import {
	transformerTwoslash,
	type TransformerTwoslashOptions,
} from "fumadocs-twoslash";
import type { BundledLanguage, ShikiTransformer } from "shiki";
import { z } from "zod";

const snippetConfig = z
	.object({
		compilerOptions: z.object({
			paths: z.record(z.string(), z.array(z.string())),
		}),
	})
	.parse(JSON.parse(readFileSync(resolve("tsconfig.snippets.json"), "utf8")));

export const POPUP_LANGUAGES: BundledLanguage[] = ["js", "json", "bash"];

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
	{ path: "demo-provider.ts", module: "demo-provider" },
	{ path: "demo-webhook.ts", module: "demo-webhook" },
	{ path: "ingestion.ts", module: "ingestion" },
	{ path: "africas-talking.ts", module: "sms/africas-talking" },
	{ path: "mobilesasa.ts", module: "sms/mobilesasa" },
	{ path: "termii.ts", module: "sms/termii" },
	{ path: "twilio.ts", module: "sms/twilio" },
	{ path: "standalone.ts", module: "sms/standalone" },
	{ path: "../db.ts", module: "db" },
	{ path: "src/db.ts", module: "db" },
	{ path: "webhook-redis.ts", module: "webhook-redis" },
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

const UNTYPED_HOVER =
	/^(?:[\w$ ().?]+: )?any(?:\n|$)|\(property\) unknown: any|\/\*unresolved\*\//;
const AMBIENT_DECLARATION =
	/^\s*(?:declare (?:global|module)\b|\/\/\/\s*<reference types=)/m;

type TypesCache = NonNullable<TransformerTwoslashOptions["typesCache"]>;
type CachedTwoslashResult = ReturnType<NonNullable<TypesCache["read"]>>;

const TWOSLASH_CACHE_DIR = resolve("node_modules/.cache/senly-twoslash");
const TWOSLASH_CACHE_VERSION = "v5";

export function computeTypesFingerprint(): string {
	const hash = createHash("sha256").update(TWOSLASH_CACHE_VERSION);
	hash.update(JSON.stringify(SNIPPET_RELATIVE_FILES));
	const probes = [
		join(SNIPPETS_DIR, "billing.ts"),
		join(SNIPPETS_DIR, "db.ts"),
		join(SNIPPETS_DIR, "demo-provider.ts"),
		join(SNIPPETS_DIR, "demo-webhook.ts"),
		join(SNIPPETS_DIR, "ingestion.ts"),
		join(SNIPPETS_DIR, "webhook-redis.ts"),
		join(SNIPPETS_DIR, "auth.ts"),
		join(PACKAGES_DIR, "senly/dist/index.d.ts"),
		...Object.entries(snippetConfig.compilerOptions.paths)
			.filter(([name]) => /^@senlys\/(?:provider|sms)(?:\/|$)/.test(name))
			.flatMap(([, files]) => files.map((file) => resolve(file))),
		join(PACKAGES_DIR, "email/dist/index.d.ts"),
		join(PACKAGES_DIR, "mcp/dist/index.d.ts"),
		join(PACKAGES_DIR, "sandbox/dist/index.d.ts"),
		join(PACKAGES_DIR, "ingestion/dist/index.d.ts"),
		join(PACKAGES_DIR, "ingestion/dist/mqtt.d.ts"),
		join(PACKAGES_DIR, "ingestion/dist/redis-store.d.ts"),
		join(PACKAGES_DIR, "ingestion/dist/types.d.ts"),
		join(PACKAGES_DIR, "redis/dist/index.d.ts"),
		join(PACKAGES_DIR, "webhooks/dist/index.d.ts"),
		join(PACKAGES_DIR, "schema/dist/index.d.ts"),
		join(PACKAGES_DIR, "react/dist/index.d.ts"),
		join(PACKAGES_DIR, "nuxt/dist/module.d.mts"),
		join(PACKAGES_DIR, "nuxt/dist/runtime/config.d.ts"),
		join(PACKAGES_DIR, "vue/dist/index.d.ts"),
		join(PACKAGES_DIR, "svelte/dist/index.d.ts"),
		join(PACKAGES_DIR, "ui/dist/index.d.ts"),
	];
	for (const file of probes) {
		try {
			const st = statSync(file);
			hash.update(`${file}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
		} catch {
			hash.update(`${file}:missing\n`);
		}
	}
	return hash.digest("hex").slice(0, 16);
}

const typesFingerprint = computeTypesFingerprint();

function createDiskTypesCache(): TypesCache {
	const keyOf = (code: string, lang: string) =>
		createHash("sha256")
			.update(typesFingerprint)
			.update("\0")
			.update(lang)
			.update("\0")
			.update(code)
			.digest("hex")
			.slice(0, 20);

	return {
		init() {
			try {
				mkdirSync(TWOSLASH_CACHE_DIR, { recursive: true });
			} catch {}
		},
		read(code, lang) {
			const filePath = join(
				TWOSLASH_CACHE_DIR,
				`${keyOf(code, lang ?? "ts")}.json`,
			);
			if (!existsSync(filePath)) return null;
			try {
				// SAFETY: Cache files are written exclusively by this cache's write() from fumadocs-twoslash results.
				return JSON.parse(
					readFileSync(filePath, "utf8"),
				) as CachedTwoslashResult;
			} catch {
				return null;
			}
		},
		write(code, data, lang) {
			try {
				mkdirSync(TWOSLASH_CACHE_DIR, { recursive: true });
				const filePath = join(
					TWOSLASH_CACHE_DIR,
					`${keyOf(code, lang ?? "ts")}.json`,
				);
				writeFileSync(filePath, JSON.stringify(data), "utf8");
			} catch {}
		},
	};
}

export const twoslashOptions: TransformerTwoslashOptions = {
	filter: (lang, code, options, context) =>
		(lang === "ts" || lang === "tsx") &&
		!/\bno-?twoslash\b/.test(options.meta?.__raw ?? "") &&
		(context !== undefined || !AMBIENT_DECLARATION.test(code)),
	throws: false,
	typesCache: createDiskTypesCache(),
	twoslashOptions: {
		handbookOptions: { noErrors: true },
		compilerOptions: {
			lib: ["es2023", "dom", "dom.iterable"],
			jsx: "react-jsx",
			types: ["node"],
			paths: {
				...Object.fromEntries(
					Object.entries(snippetConfig.compilerOptions.paths).map(
						([name, paths]) => [
							name,
							paths.map((path) => resolve(path).replaceAll("\\", "/")),
						],
					),
				),
				"@/*": [`${SNIPPETS_DIR}/*`],
				"@/lib/*": [`${SNIPPETS_DIR}/*`],
				"~/*": [`${SNIPPETS_DIR}/*`],
				"~/lib/*": [`${SNIPPETS_DIR}/*`],
				"~/lib/billing.server": [`${SNIPPETS_DIR}/billing.ts`],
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
				"@senly/svelte/*": [`${PACKAGES_DIR}/svelte/dist/*.d.ts`],
				"@senly/vue/*": [`${PACKAGES_DIR}/vue/dist/*.d.ts`],
			},
		},
		extraFiles: snippetFiles(),
		filterNode: (node) =>
			node.type !== "hover" || !UNTYPED_HOVER.test(node.text),
	},
	rendererRich: {
		processHoverInfo: (hover) =>
			hover.replace(/(: TableBuilder)<[\s\S]*>/, "$1<…>"),
	},
};

const SHARED_TWOSLASH_KEY = Symbol.for(
	`senly.docs.sharedTwoslash.${typesFingerprint}`,
);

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
