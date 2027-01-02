import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { applyEdits, modify, parseTree } from "jsonc-parser";

import { exists, type PackageManager } from "../../core/project";
import type { PlannedFile } from "./plan";

const nuxtRules = [
	["@vercel/nft", "1.11.23", "glob", "15.0.20"],
	["@mapbox/node-pre-gyp", "2.0.3", "tar", "8.2.4"],
	["readdir-glob", "3.0.1", "minimatch", "11.0.23"],
] as const;
const walletRules = [
	["@walletconnect/core", "", "es-toolkit", "1.54.0"],
	["@walletconnect/universal-provider", "", "es-toolkit", "1.54.0"],
] as const;

const workspace = "pnpm-workspace.yaml";
export const isDependencyFile = (path: string) =>
	path === "package.json" || path === workspace;

const pnpmSettings = (
	settings: Record<string, string | Record<string, string>>,
) =>
	`overrides:\n${Object.entries(settings)
		.map(([key, value]) => `  '${key}': '${value}'\n`)
		.join("")}`;

const hasWorkspaceParent = async (cwd: string) => {
	for (let dir = dirname(cwd); dir !== cwd; dir = dirname(dir)) {
		if (await exists(join(dir, workspace))) return true;
		try {
			const parent = JSON.parse(
				await readFile(join(dir, "package.json"), "utf8"),
			);
			if (parent?.workspaces) return true;
		} catch (error) {
			if (
				!(error instanceof Error && "code" in error && error.code === "ENOENT")
			)
				return true;
		}
		if (dir === dirname(dir)) break;
	}
	return false;
};

export const planDependencyOverrides = async (
	cwd: string,
	manager: PackageManager,
	manifest: string,
	installed: ReadonlySet<string>,
): Promise<PlannedFile | undefined> => {
	const nuxt = installed.has("nuxt") || installed.has("@senly/nuxt");
	const wallet = installed.has("@walletconnect/universal-provider");
	if (!nuxt && !wallet) return;
	const rules = [...(nuxt ? nuxtRules : []), ...(wallet ? walletRules : [])];
	const field = manager === "yarn" ? "resolutions" : "overrides";
	const path = manager === "pnpm" ? workspace : "package.json";
	const settings: Record<string, string | Record<string, string>> = {};
	for (const [parent, version, child, pin] of rules) {
		if (manager === "yarn") {
			const selector = version ? `${parent}@npm:${version}` : parent;
			settings[`${selector}/${child}`] = pin;
			if (parent === "readdir-glob")
				settings[`${parent}@npm:3.0.0/${child}`] = pin;
		} else {
			const selector =
				version && !installed.has(parent)
					? `${parent}@${version.split(".")[0]}`
					: parent;
			if (manager === "pnpm") settings[`${selector}>${child}`] = pin;
			else settings[selector] = { [child]: pin };
		}
	}
	const snippet =
		manager === "pnpm"
			? pnpmSettings(settings)
			: JSON.stringify({ [field]: settings }, null, 2);
	const manual: PlannedFile = {
		path,
		before: null,
		after: "",
		status: "manual",
		manual: `Review dependency rules at the workspace root. Merge these entries into ${path} and run ${manager} install.\n${snippet}`,
	};
	const planned = (before: string | null, after: string): PlannedFile => ({
		path,
		before,
		after,
		status: before === null ? "create" : "update",
		manual: "",
		preview: snippet,
	});
	if (await hasWorkspaceParent(cwd)) return manual;
	const meta = await lstat(join(cwd, path)).catch((error) => {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			return null;
		throw error;
	});
	if (meta && (!meta.isFile() || meta.nlink !== 1)) return manual;
	if (path === workspace) {
		if (!meta) return planned(null, snippet);
		const current = await readFile(join(cwd, path), "utf8");
		if (current === snippet) return;
		if (nuxt && wallet) {
			const subset = Object.fromEntries(
				Object.entries(settings).filter(
					([key]) => !key.startsWith("@walletconnect/"),
				),
			);
			if (current === pnpmSettings(subset)) return planned(current, snippet);
		}
		return manual;
	}
	const pkg = JSON.parse(manifest);
	const current = pkg[field] === undefined ? {} : pkg[field];
	if (!(current instanceof Object) || Array.isArray(current)) return manual;
	if (manager === "bun" && pkg.resolutions !== undefined) return manual;
	const missing = Object.entries(settings).filter(
		([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value),
	);
	if (missing.length === 0) return;
	for (const [key] of missing) {
		const rule = rules.find(([parent]) => key.startsWith(parent));
		if (
			!rule ||
			Object.keys(current).some(
				(other) =>
					other.includes(rule[0]) ||
					other === rule[2] ||
					other.startsWith(rule[2] + "@") ||
					other.endsWith("/" + rule[2]) ||
					other.endsWith(">" + rule[2]),
			)
		)
			return manual;
	}
	const tree = parseTree(manifest);
	if (
		tree?.children?.filter((p) => p.children?.[0]?.value === field).length !==
		(pkg[field] === undefined ? 0 : 1)
	)
		return manual;
	const indent = manifest.match(/\n([\t ]+)"/)?.[1] ?? "  ";
	const edits = modify(
		manifest,
		[field],
		{ ...current, ...Object.fromEntries(missing) },
		{
			formattingOptions: {
				insertSpaces: indent[0] !== "\t",
				tabSize: indent.length,
				eol: manifest.includes("\r\n") ? "\r\n" : "\n",
			},
		},
	);
	const after = applyEdits(manifest, edits);
	return planned(manifest, after);
};

export const replaceDependencyFile = async (
	cwd: string,
	file: PlannedFile,
	changed: () => Error,
) => {
	const path = join(cwd, file.path);
	const meta = await lstat(path);
	if (!meta.isFile() || meta.nlink !== 1) throw changed();
	const temp = join(cwd, `.senly-${randomUUID()}.tmp`);
	const handle = await open(temp, "wx", 0o600);
	try {
		try {
			await handle.writeFile(file.after);
			await handle.chmod(meta.mode & 0o777);
		} finally {
			await handle.close();
		}
		const latest = await lstat(path);
		if (
			!latest.isFile() ||
			meta.ino !== latest.ino ||
			meta.dev !== latest.dev ||
			meta.mode !== latest.mode ||
			latest.nlink !== 1 ||
			(await readFile(path, "utf8")) !== file.before
		)
			throw changed();
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true });
	}
};
