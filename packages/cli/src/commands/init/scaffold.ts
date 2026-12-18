import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { CliError } from "../../core/errors";
import { run } from "../../core/exec";
import { exists, type PackageManager } from "../../core/project";
import { cli } from "../../core/runner";
import { planStarter, type ScaffoldFramework } from "./starters";

const YARN_NODE_LINKER = "nodeLinker: node-modules\n";
const MAX_APP_NAME_LENGTH = 214;

export const needsScaffold = async (cwd: string): Promise<boolean> =>
	!(await exists(join(cwd, "package.json"), "file"));

export const isValidAppName = (name: string): boolean =>
	name.length <= MAX_APP_NAME_LENGTH &&
	/^[a-z0-9~-][a-z0-9._~-]*$/.test(name) &&
	name !== "node_modules" &&
	name !== "favicon.ico";

export const isCurrentDirInput = (value: string): boolean => {
	const trimmed = value.trim();
	return trimmed === "." || trimmed === "./";
};

export const packageNameFromDir = (
	dir: string,
	fallback = "my-app",
): string => {
	const raw = basename(resolve(dir))
		.toLowerCase()
		.replace(/[^a-z0-9._~-]+/g, "-")
		.replace(/^[._-]+/, "")
		.replace(/-+$/, "")
		.slice(0, MAX_APP_NAME_LENGTH);
	return isValidAppName(raw) ? raw : fallback;
};

export const alternateAppName = (name: string): string => {
	const suffix = "-app";
	if (name.length + suffix.length <= MAX_APP_NAME_LENGTH) {
		return `${name}${suffix}`;
	}
	return `${name.slice(0, MAX_APP_NAME_LENGTH - suffix.length)}${suffix}`;
};

export const isFolderAvailable = async (dir: string): Promise<boolean> => {
	try {
		if (!(await lstat(dir)).isDirectory()) return false;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "ENOENT";
	}
	const entries = await readdir(dir);
	return entries.every((entry) => entry === ".git");
};

export const isInsideGitRepo = async (dir: string): Promise<boolean> => {
	for (let current = resolve(dir); ; current = dirname(current)) {
		if (await exists(join(current, ".git"))) return true;
		if (dirname(current) === current) return false;
	}
};

export const initGitRepo = async (
	dir: string,
): Promise<{ ok: boolean; stderr: string }> => {
	try {
		const result = await run("git", ["init"], { cwd: dir });
		return { ok: result.code === 0, stderr: result.stderr.trim() };
	} catch (error) {
		return {
			ok: false,
			stderr: error instanceof Error ? error.message : String(error),
		};
	}
};

export interface StarterFiles {
	files: Map<string, string>;
	dirs: Set<string>;
}

export const buildStarterFiles = (
	framework: ScaffoldFramework,
	name: string,
	packageManager: PackageManager,
): StarterFiles => {
	const starter = planStarter(framework, name, packageManager);
	const files = new Map<string, string>(
		starter.files.map((file) => [file.path, file.content]),
	);
	if (
		packageManager === "yarn" &&
		!files.has(".yarnrc.yml") &&
		!files.has(".yarnrc")
	) {
		files.set(".yarnrc.yml", YARN_NODE_LINKER);
	}
	const dirs = new Set<string>(starter.dirs ?? []);
	for (const path of files.keys()) {
		const slash = path.indexOf("/");
		if (slash !== -1) dirs.add(path.slice(0, slash));
	}
	return { files, dirs };
};

export const scaffoldApp = async (input: {
	cwd: string;
	dir?: string;
	name: string;
	framework: ScaffoldFramework;
	packageManager: PackageManager;
	files?: ReadonlyMap<string, string>;
	dirs?: ReadonlySet<string>;
	fixes?: { retry: (name: string) => string };
}): Promise<string> => {
	const { cwd, name, framework, packageManager } = input;
	const retry =
		input.fixes?.retry ?? ((other: string) => cli("init", "--name", other));
	const dir = input.dir === undefined ? resolve(cwd, name) : resolve(input.dir);
	if (!(await isFolderAvailable(dir))) {
		throw new CliError({
			reason: "file_exists",
			message: `Can't create ${name}. The folder isn't empty.`,
			rows: [["Folder", dir]],
			fix: {
				text: "Pick another name, then run:",
				command: retry(alternateAppName(name)),
			},
			data: { path: dir },
		});
	}

	const starter =
		input.files !== undefined && input.dirs !== undefined
			? { files: input.files, dirs: input.dirs }
			: buildStarterFiles(framework, name, packageManager);
	await mkdir(dir, { recursive: true });
	for (const sub of starter.dirs) {
		await mkdir(join(dir, sub), { recursive: true });
	}
	for (const [rel, content] of starter.files) {
		const target = join(dir, rel);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, content, { flag: "wx" });
	}
	return dir;
};
