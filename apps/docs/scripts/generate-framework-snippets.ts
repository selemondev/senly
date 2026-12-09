import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { codeToHast, type ShikiTransformer } from "shiki";

import { SENLY_CODE_THEME } from "../src/components/docs/code-theme";
import { FRAMEWORK_FILES } from "../src/components/landing/frameworks-snippets";
import { getSharedTwoslashTransformer } from "../src/lib/twoslash";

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
		const key = k === "class" ? "className" : k;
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
const CACHE_VERSION = "v1";

function computeFingerprint(): string {
	const hash = createHash("sha256").update(CACHE_VERSION);
	const files = [
		join(process.cwd(), "src/components/landing/frameworks-snippets.ts"),
		join(process.cwd(), "src/lib/twoslash.ts"),
		join(process.cwd(), "src/components/docs/code-theme.ts"),
	];
	for (const file of files) {
		try {
			const st = statSync(file);
			hash.update(`${file}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
		} catch {
			hash.update(`${file}:missing\n`);
		}
	}
	return hash.digest("hex").slice(0, 16);
}

const fingerprint = computeFingerprint();
if (
	existsSync(FINGERPRINT_FILE) &&
	readFileSync(FINGERPRINT_FILE, "utf8").trim() === fingerprint
) {
	process.exit(0);
}

mkdirSync(join(OUT_DIR, "dark"), { recursive: true });
mkdirSync(join(OUT_DIR, "light"), { recursive: true });

const twoslash = getSharedTwoslashTransformer();
const stripPreProps: ShikiTransformer = {
	pre(node) {
		delete node.properties.tabindex;
		delete node.properties.style;
	},
};

let written = 0;
for (const [id, files] of Object.entries(FRAMEWORK_FILES)) {
	if (id === "nextjs") continue;

	const darkFiles: { name: string; tree: CompactNode }[] = [];
	const lightFiles: { name: string; tree: CompactNode }[] = [];

	for (const file of files) {
		const darkHast = await codeToHast(file.code, {
			lang: "ts",
			theme: "github-dark",
			meta: { __raw: "twoslash" },
			transformers: [twoslash, stripPreProps],
		});
		const lightHast = await codeToHast(file.code, {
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
