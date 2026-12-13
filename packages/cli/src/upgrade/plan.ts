import { randomUUID } from "node:crypto";
import {
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";

import type { CodemodNotice, Release } from "./releases";

const SOURCE_EXTENSIONS = new Set([
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
]);

const SKIPPED_FOLDERS = new Set([
	"node_modules",
	"dist",
	"build",
	"coverage",
	"out",
]);

const referencesSenly = (source: string) =>
	source.includes("@senly/") || source.includes("@senlys/core");

export const findSourceFiles = async (root: string): Promise<string[]> => {
	const found: string[] = [];
	const visit = async (dir: string): Promise<void> => {
		const entries = await readdir(dir, { withFileTypes: true });
		const folders: string[] = [];
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.isDirectory()) {
				if (!SKIPPED_FOLDERS.has(entry.name))
					folders.push(join(dir, entry.name));
			} else if (SOURCE_EXTENSIONS.has(extname(entry.name))) {
				found.push(join(dir, entry.name));
			}
		}
		await Promise.all(folders.map(visit));
	};
	await visit(root);
	return found.toSorted();
};

export interface FileChange {
	path: string;
	file: string;
	before: string;
	after: string;
	codemods: string[];
	diffBefore?: string;
	diffAfter?: string;
	notices?: CodemodNotice[];
}

export const planUpgrade = async (
	root: string,
	paths: string[],
	releases: readonly Release[],
): Promise<FileChange[]> => {
	const changes: FileChange[] = [];
	for (const path of paths) {
		const before = await readFile(path, "utf8");
		if (!referencesSenly(before)) continue;
		const file = relative(root, path) || path;
		let after = before;
		let diffBefore = before;
		let diffAfter = before;
		const applied: string[] = [];
		const fileNotices: CodemodNotice[] = [];
		for (const release of releases) {
			for (const codemod of release.codemods) {
				const previous = after;
				const next = codemod.transform(previous, path);
				if (codemod.notices) {
					fileNotices.push(...codemod.notices(previous, next, file));
				}
				if (next === previous) continue;
				after = next;
				applied.push(codemod.id);
				diffAfter = codemod.transform(diffAfter, path);
				if (codemod.redactDiff) {
					const redacted = codemod.redactDiff(diffBefore, diffAfter);
					diffBefore = redacted.before;
					diffAfter = redacted.after;
				} else if (codemod.redactBefore) {
					diffBefore = codemod.redactBefore(diffBefore);
				}
			}
		}
		if (after !== before) {
			const change: FileChange = {
				path,
				file,
				before,
				after,
				codemods: applied,
			};
			if (diffBefore !== before) change.diffBefore = diffBefore;
			if (diffAfter !== after) change.diffAfter = diffAfter;
			if (fileNotices.length > 0) change.notices = fileNotices;
			changes.push(change);
		}
	}
	return changes;
};

export const collectUpgradeNotices = async (
	root: string,
	paths: string[],
	releases: readonly Release[],
): Promise<CodemodNotice[]> => {
	const notices: CodemodNotice[] = [];
	for (const path of paths) {
		const content = await readFile(path, "utf8");
		if (!referencesSenly(content)) continue;
		const file = relative(root, path) || path;
		for (const release of releases) {
			for (const codemod of release.codemods) {
				if (!codemod.notices) continue;
				notices.push(...codemod.notices(content, content, file));
			}
		}
	}
	return notices;
};

export const writeChanges = async (changes: FileChange[]): Promise<void> => {
	const staged: { temporary: string; path: string }[] = [];
	try {
		for (const change of changes) {
			const { mode } = await stat(change.path);
			const temporary = join(
				dirname(change.path),
				`.senly-upgrade-${randomUUID()}.tmp`,
			);
			await writeFile(temporary, change.after, { mode });
			staged.push({ temporary, path: change.path });
		}
	} catch (error) {
		await Promise.all(
			staged.map(({ temporary }) => rm(temporary, { force: true })),
		);
		throw error;
	}
	for (const { temporary, path } of staged) await rename(temporary, path);
};
