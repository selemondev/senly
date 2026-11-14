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

import type { Release } from "./releases";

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
}

export const planUpgrade = async (
	root: string,
	paths: string[],
	releases: readonly Release[],
): Promise<FileChange[]> => {
	const changes: FileChange[] = [];
	for (const path of paths) {
		const before = await readFile(path, "utf8");
		if (!before.includes("@senly/")) continue;
		let after = before;
		const applied: string[] = [];
		for (const release of releases) {
			for (const codemod of release.codemods) {
				const next = codemod.transform(after, path);
				if (next === after) continue;
				after = next;
				applied.push(codemod.id);
			}
		}
		if (after !== before) {
			changes.push({
				path,
				file: relative(root, path) || path,
				before,
				after,
				codemods: applied,
			});
		}
	}
	return changes;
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
