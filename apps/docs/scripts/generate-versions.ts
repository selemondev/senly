import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

import { listApiVersions } from "@senly/core/openapi";
import { z } from "zod";

import { agentGuides } from "./agent-guides";
import { buildApiReference } from "./api-reference";
import { archivedMdx, readSnapshot } from "./docs-snapshot";

const { current, versions } = listApiVersions();
const snapshots = new Map([
	["2026-11-26", "7c2aa9bc7f050ba34a63e535c21c38a04b909363"],
]);

function snapshotRef(version: string, next: string) {
	const pinned = snapshots.get(version);
	if (pinned) return pinned;
	const release = execFileSync(
		"git",
		[
			"log",
			"--reverse",
			"--format=%H",
			"-S",
			`export const LATEST_VERSION = "${next}"`,
			"--",
			"../../packages/senly/src/utils/version.ts",
		],
		{ encoding: "utf8" },
	)
		.trim()
		.split("\n")[0];
	if (!release)
		throw new Error(
			`No docs snapshot for ${version}. Pin its last commit before ${next}.`,
		);
	return execFileSync("git", ["rev-parse", `${release}^`], {
		encoding: "utf8",
	}).trim();
}

function write(path: string, content: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function readCurrent() {
	const files = new Map<string, string>();
	for (const root of ["content/docs", "snippets"]) {
		for (const entry of readdirSync(root, {
			recursive: true,
			withFileTypes: true,
		})) {
			if (!entry.isFile()) continue;
			const path = join(entry.parentPath, entry.name);
			files.set(path.replace(/^content\//, ""), readFileSync(path, "utf8"));
		}
	}
	return files;
}

function readableSource(
	path: string,
	source: string,
	files: Map<string, string>,
) {
	return archivedMdx(source)
		.replace(/^---\n([\s\S]*?)\n---\n(?:\s*import [^\n]+\n)*/, "$1\n")
		.replaceAll(
			/<include\b[^>]*>\s*([^<#]+?)(?:#[^<]+)?\s*<\/include>/g,
			(_, src: string) => {
				const snippet = normalize(join("content", dirname(path), src.trim()));
				const content = files.get(snippet);
				if (content === undefined)
					throw new Error(`Unknown include ${snippet} in ${path}`);
				return content;
			},
		)
		.replaceAll(/^(?:---|\s*<\/?[A-Z][^>]*>|\s*\/>|\s*\x60\x60\x60.*)$/gm, "")
		.replaceAll(/^\s*$/gm, "")
		.replaceAll(/\n+/g, "\n")
		.trim();
}

function changes(before: string, after: string) {
	if (before === after) return [];
	write(".versions/before", `${before}\n`);
	write(".versions/after", `${after}\n`);
	const result = spawnSync(
		"git",
		[
			"diff",
			"--no-index",
			"--no-ext-diff",
			"--no-color",
			"-U0",
			"--",
			".versions/before",
			".versions/after",
		],
		{ encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
	);
	if (result.status !== 1)
		throw new Error(result.stderr || "Could not compare documentation");
	const headings = after
		.split("\n")
		.map((line) => line.match(/^##+ (.*)/)?.[1]);
	const output: string[] = [];
	let section = "";
	for (const line of result.stdout.trimEnd().split("\n").slice(4)) {
		const hunk = /^@@ .*? \+(\d+)/.exec(line);
		if (hunk) {
			const title = headings.slice(0, Number(hunk[1])).findLast(Boolean);
			if (title && title !== section) {
				output.push(title);
				section = title;
			}
		} else if (line.startsWith("+") || line.startsWith("-")) {
			const text = line
				.slice(1)
				.replaceAll(/\[([^\]]+)\]\(\/docs[^)]*\)/g, "$1")
				.replaceAll(/\x60([^\x60]+)\x60/g, "$1")
				.replaceAll(/\*\*([^*]+)\*\*/g, "$1")
				.trimEnd();
			if (text !== `## ${section}` && text !== `### ${section}`)
				output.push(`${line[0]} ${text}`);
		}
	}
	return output;
}

const latest = readCurrent();
const dates = /^\d{4}-\d{2}-\d{2}$/;
const manifest = ".versions/releases.json";
const previous = existsSync(manifest)
	? z
			.object({ versions: z.array(z.string().regex(dates)) })
			.parse(JSON.parse(readFileSync(manifest, "utf8"))).versions
	: [];
for (const version of versions) {
	if (!dates.test(version)) throw new Error(`Invalid API version ${version}`);
	if (!previous.includes(version) && existsSync(join("content", version)))
		throw new Error(`Found an unmanaged directory at content/${version}.`);
}
for (const version of previous)
	rmSync(join("content", version), { recursive: true, force: true });
for (const folder of [".versions", "public/docs-changes"])
	rmSync(folder, { recursive: true, force: true });

write(manifest, JSON.stringify({ current, versions: versions.toReversed() }));
write(".versions/guides.json", JSON.stringify(agentGuides(current)));
for (const [index, version] of versions.entries()) {
	const next = versions[index + 1];
	const files = next
		? await readSnapshot(version, snapshotRef(version, next))
		: latest;
	if (next) {
		for (const file of await buildApiReference(version))
			files.set(file.path, file.content);
	}
	for (const [path, source] of files) {
		if (path.startsWith("snippets/")) {
			if (next) write(join(".versions", version, path), source);
			continue;
		}
		const target = join("content", version, relative("docs", path));
		let page = source.replaceAll(
			/(?<=\(|["'])\/docs(?!\/\d{4}-\d{2}-\d{2})(?=[/)"'#?\s]|$)/g,
			`/docs/${version}`,
		);
		if (!path.endsWith(".mdx")) {
			write(target, page);
			continue;
		}
		const expanded = readableSource(path, source, files);
		for (const [, pin] of expanded.matchAll(
			/^\s*["']?(?:api_)?version["']?\s*:\s*["'](\d{4}-\d{2}-\d{2})["']/gm,
		)) {
			if (pin !== version) throw new Error(`${path} uses ${pin} in ${version}`);
		}

		if (next) {
			page = page.replaceAll(
				/(<include\b[^>]*>\s*(?:\.\.\/)+)snippets\//g,
				`$1.versions/${version}/snippets/`,
			);
			const after = latest.get(path);
			if (after !== undefined) {
				const diff = changes(expanded, readableSource(path, after, latest));
				const slug = path.replace(/\.mdx$/, "").replace(/\/index$/, "");
				write(
					`public/docs-changes/${version}/${slug}.json`,
					JSON.stringify(diff),
				);
			}
		}
		write(target, page);
	}
	console.log(`Prepared docs for ${version}`);
}
