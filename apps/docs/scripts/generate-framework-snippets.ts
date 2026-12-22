import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, join } from "node:path";

import {
	codeToHast,
	getSingletonHighlighter,
	type ShikiTransformer,
} from "shiki";

import { SENLY_CODE_THEME } from "../src/components/docs/code-theme.ts";
import {
	computeTypesFingerprint,
	getSharedTwoslashTransformer,
	POPUP_LANGUAGES,
} from "../src/lib/twoslash.ts";

const rawSnippets = registerHooks({
	resolve(specifier, context, next) {
		if (!specifier.startsWith("@snippets/") || !specifier.endsWith("?raw"))
			return next(specifier, context);
		const path = join("snippets", specifier.slice("@snippets/".length, -4));
		const source = readFileSync(path, "utf8");
		return {
			shortCircuit: true,
			url: `data:text/javascript,export default ${encodeURIComponent(JSON.stringify(source))}`,
		};
	},
});
const { FRAMEWORK_FILES } =
	await import("../src/components/landing/frameworks-snippets.ts");
rawSnippets.deregister();

type ScalarProp = string | number | boolean;
type CompactNode =
	| string
	| [string, Record<string, ScalarProp> | null, CompactNode[]];

type ShikiRoot = Awaited<ReturnType<typeof codeToHast>>;
type ShikiChild = ShikiRoot["children"][number];
type ShikiElement = Extract<ShikiChild, { type: "element" }>;

function normalizeProps(
	raw: ShikiElement["properties"] | undefined,
): Record<string, ScalarProp> | null {
	if (!raw) return null;
	const out: Record<string, ScalarProp> = {};
	let hasAny = false;
	for (const [k, v] of Object.entries(raw)) {
		if (v === undefined || v === null) continue;
		const key = k === "class" ? "className" : k === "tabindex" ? "tabIndex" : k;
		if (Array.isArray(v)) {
			out[key] = v.join(" ");
			hasAny = true;
		} else if (
			Object.prototype.toString.call(v) === "[object String]" ||
			Object.prototype.toString.call(v) === "[object Number]" ||
			Object.prototype.toString.call(v) === "[object Boolean]"
		) {
			out[key] = v;
			hasAny = true;
		}
	}
	return hasAny ? out : null;
}

function compactChild(node: ShikiChild): CompactNode | null {
	if (node.type === "text") {
		return node.value;
	}
	if (node.type === "element") {
		const children = node.children
			.map(compactChild)
			.filter((n): n is CompactNode => n !== null);
		return [node.tagName, normalizeProps(node.properties), children];
	}
	return null;
}

function compactRoot(root: ShikiRoot): CompactNode {
	for (const child of root.children) {
		const compacted = compactChild(child);
		if (compacted !== null) return compacted;
	}
	return "";
}

const OUT_DIR = join(process.cwd(), "public/snippets/frameworks");
const FINGERPRINT_FILE = join(OUT_DIR, ".fingerprint");
const fingerprint = createHash("sha256")
	.update(readFileSync(import.meta.filename))
	.update(JSON.stringify(FRAMEWORK_FILES))
	.update(JSON.stringify(SENLY_CODE_THEME))
	.update(computeTypesFingerprint())
	.digest("hex")
	.slice(0, 16);
if (
	existsSync(FINGERPRINT_FILE) &&
	readFileSync(FINGERPRINT_FILE, "utf8").trim() === fingerprint
) {
	process.exit(0);
}

mkdirSync(join(OUT_DIR, "dark"), { recursive: true });
mkdirSync(join(OUT_DIR, "light"), { recursive: true });

const stripPreProps: ShikiTransformer = {
	pre(node) {
		if (this.options.meta?.__raw === "twoslash" && !this.meta.twoslash)
			throw new Error("Twoslash failed to analyze a framework snippet");
		delete node.properties.tabindex;
		delete node.properties.style;
	},
};

function typedExample(id: string, name: string, code: string): string {
	const setup: string[] = [];
	if (id === "bun") setup.push('/// <reference types="bun" />');
	if (id === "nuxt" && name === "nuxt.config.ts") {
		setup.push(
			'declare function defineNuxtConfig(config: { modules: string[]; senly: import("@senlys/nuxt").ModuleOptions }): unknown;',
		);
	}
	if (id === "nuxt" && code.includes("useSenly()")) {
		setup.push(
			'declare const config: import("@senlys/nuxt/config").SenlyDefinition;',
			"declare function useSenly(): Awaited<ReturnType<typeof config.create>>;",
		);
	}
	if (id === "sveltekit" && code.includes("./$types")) {
		setup.push(
			"// @filename: $types.ts",
			'export type { RequestHandler } from "@sveltejs/kit";',
			"// @filename: +server.ts",
		);
	}
	if (id === "react-router" && code.includes("./+types/")) {
		setup.push(
			`// @filename: +types/${basename(name)}`,
			"export namespace Route {",
			'  export type LoaderArgs = import("react-router").LoaderFunctionArgs;',
			'  export type ActionArgs = import("react-router").ActionFunctionArgs;',
			"}",
			`// @filename: ${basename(name)}`,
		);
	}
	if (code.includes("request.json()")) {
		setup.push(
			"declare global {",
			"  interface Body {",
			"    json(): Promise<{ customerId: string; priceId: string; attemptId: string }>;",
			"  }",
			"}",
		);
	}
	return setup.length ? [...setup, "// ---cut---", code].join("\n") : code;
}

await getSingletonHighlighter({ langs: POPUP_LANGUAGES, themes: [] });
const twoslash = getSharedTwoslashTransformer();
let written = 0;
for (const [id, files] of Object.entries(FRAMEWORK_FILES)) {
	if (id === "nextjs") continue;

	const darkFiles: { name: string; tree: CompactNode }[] = [];
	const lightFiles: { name: string; tree: CompactNode }[] = [];

	for (const file of files) {
		const darkHast = await codeToHast(file.code, {
			lang: "ts",
			theme: "github-dark",
			transformers: [stripPreProps],
		});
		const lightHast = await codeToHast(typedExample(id, file.name, file.code), {
			lang: "ts",
			theme: SENLY_CODE_THEME,
			meta: { __raw: "twoslash" },
			transformers: [twoslash, stripPreProps],
		});
		darkFiles.push({ name: file.name, tree: compactRoot(darkHast) });
		lightFiles.push({ name: file.name, tree: compactRoot(lightHast) });
	}

	writeFileSync(
		join(OUT_DIR, "dark", `${id}.json`),
		JSON.stringify({ files: darkFiles }),
	);
	writeFileSync(
		join(OUT_DIR, "light", `${id}.json`),
		JSON.stringify({ files: lightFiles }),
	);
	written += 2;
}

writeFileSync(FINGERPRINT_FILE, `${fingerprint}\n`);
console.log(
	`Wrote ${written} framework snippet bundles to public/snippets/frameworks.`,
);
process.exit(0);
