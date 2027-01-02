import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Range, satisfies, valid } from "semver";

import {
	GUIDE_FOLDER,
	guideProblems,
	latestReleaseTag,
} from "../release/check-breaking-changes.ts";
import {
	type Manifest,
	publicScope,
	REPO_ROOT,
	workspacePackages,
} from "../release/packages.ts";
import { peerGuideVersion } from "../release/release-version.ts";

interface BaseLock {
	workspaces: Record<string, LockedWorkspace>;
}

interface LockedWorkspace {
	name: string;
	peerDependencies?: Record<string, string>;
	optionalPeers?: string[];
}

function nextPrerelease(version: string) {
	const child = valid(`${version}.0`);
	if (child) return child;

	const alphabet =
		"-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
	const start = version.indexOf("-") + 1;
	const parts = version.slice(start).split(".");
	while (parts.length) {
		const id = parts.pop()!;
		const prefix =
			version.slice(0, start) + (parts.length ? parts.join(".") + "." : "");
		if (/^\d+$/.test(id)) {
			const value = Number(id);
			let step = 1;
			while (value + step === value) step *= 2;
			return valid(`${prefix}${BigInt(value + step)}`) ?? `${prefix}-`;
		}
		const extended = valid(`${prefix}${id}-`);
		if (extended) return extended;
		for (let i = id.length - 1; i >= 0; i--) {
			const next = alphabet[alphabet.indexOf(id[i]!) + 1];
			if (!next) continue;
			const candidate = id.slice(0, i) + next;
			if (!/^\d+$/.test(candidate)) return prefix + candidate;
			return valid(`${prefix}${candidate}-`) ?? prefix + id.slice(0, i) + "A";
		}
	}
	return null;
}

function preservesSupport(previous: string, current: string) {
	const before = new Range(previous);
	const after = new Range(current);
	const boundaries = new Set(["0.0.0"]);
	for (const comparator of [...before.set, ...after.set].flat()) {
		if (!comparator.value) continue;
		const { major, minor, patch, prerelease, version } = comparator.semver;
		boundaries.add(version);
		if (prerelease.length) {
			const stable = `${major}.${minor}.${patch}`;
			boundaries.add(`${stable}-0`);
			const successor = nextPrerelease(version);
			if (successor) boundaries.add(successor);
			boundaries.add(stable);
		} else {
			boundaries.add(`${major}.${minor}.${patch + 1}`);
		}
	}
	for (const version of boundaries) {
		if (before.test(version) && !after.test(version)) return false;
	}
	return true;
}

export function peerChanges(previous: LockedWorkspace, current: Manifest) {
	const changes = new Map<string, string>();
	for (const [name, range] of Object.entries(previous.peerDependencies ?? {})) {
		const next = current.peerDependencies?.[name];
		if (!next || (next !== range && !preservesSupport(range, next))) {
			changes.set(name, `${range} → ${next ?? "removed"}`);
		}
	}
	for (const name of Object.keys(current.peerDependencies ?? {})) {
		if (
			!current.peerDependenciesMeta?.[name]?.optional &&
			(!previous.peerDependencies?.[name] ||
				previous.optionalPeers?.includes(name))
		) {
			changes.set(name, "now required");
		}
	}
	return changes;
}

function installed(dir: string, name: string): Manifest | undefined {
	const file = join(dir, "node_modules", name, "package.json");
	if (!existsSync(file)) return;
	return JSON.parse(readFileSync(file, "utf8"));
}

export function installationProblems(
	dir: string,
	manifest: Manifest,
): string[] {
	const problems: string[] = [];
	for (const group of [
		"dependencies",
		"devDependencies",
		"peerDependencies",
	] as const) {
		for (const [name, spec] of Object.entries(manifest[group] ?? {})) {
			const pkg = installed(dir, name);
			if (
				!pkg &&
				group === "peerDependencies" &&
				manifest.peerDependenciesMeta?.[name]?.optional
			)
				continue;
			const range = spec.replace(/^workspace:/, "").replace(/^npm:.+@/, "");
			if (
				!pkg?.version ||
				!satisfies(pkg.version, range, {
					includePrerelease: spec === "workspace:*",
				})
			) {
				problems.push(
					`${dir}: ${group} needs ${name}@${spec}, found ${pkg?.version ?? "no installation"}`,
				);
			}
		}
	}
	const compiler = installed(dir, "typescript")?.version;
	const twoslash = installed(dir, "fumadocs-twoslash")?.dependencies
		?.typescript;
	if (twoslash && (!compiler || !satisfies(compiler, twoslash))) {
		problems.push(
			`${dir}: fumadocs-twoslash needs TypeScript ${twoslash}, found ${compiler ?? "no installation"}`,
		);
	}
	return problems;
}

export function documentsPeerChange(
	previous: string,
	current: string,
	workspace: string,
	peer: string,
) {
	if (guideProblems(current, 1).length) return false;
	const sections = (guide: string) =>
		guide
			.split(/^## /m)
			.slice(1)
			.map((section) => section.trim());
	const existing = new Set(sections(previous));
	return sections(current).some(
		(section) =>
			!existing.has(section) &&
			section.includes(`\`${peer}\``) &&
			(section.includes(`\`${workspace}\``) ||
				section.includes(`\`${publicScope(workspace)}\``)),
	);
}

export function comparisonBases(
	sha: string | undefined,
	cwd: string,
): string[] {
	if (!sha || !/^[a-f0-9]{40}$/.test(sha) || /^0+$/.test(sha)) {
		throw new Error(
			"Set BASE_SHA to the commit before the push or the base of the pull request.",
		);
	}
	const release = latestReleaseTag(cwd);
	return release ? [sha, release] : [sha];
}

async function check() {
	const bases = comparisonBases(process.env.BASE_SHA, REPO_ROOT);
	const packages = workspacePackages();
	const problems = packages.flatMap(({ dir, manifest }) =>
		installationProblems(dir, manifest),
	);
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			encoding: "utf8",
			maxBuffer: 16 * 1024 * 1024,
		});
	const version = valid(
		packages.find(({ dir }) => dir === ".")?.manifest.version,
	);
	if (!version) throw new Error("Invalid release version");
	const guideVersion = await peerGuideVersion(version, REPO_ROOT);
	const guide = join(GUIDE_FOLDER, `${guideVersion}.md`);
	const migration = existsSync(guide) ? readFileSync(guide, "utf8") : "";
	// A later feature can move an earlier peer change into a different release guide.
	for (const base of bases) {
		// SAFETY: Bun records workspace dependencies and optional peers in bun.lock.
		const lock = Bun.JSONC.parse(git("show", `${base}:bun.lock`)) as BaseLock;
		const previous = new Map(
			Object.values(lock.workspaces).map((workspace) => [
				workspace.name,
				workspace,
			]),
		);
		const priorGuide =
			migration && git("ls-tree", base, "--", guide)
				? git("show", `${base}:${guide}`)
				: "";
		for (const { dir, manifest } of packages) {
			const old = manifest.name && previous.get(manifest.name);
			if (!old) continue;
			for (const [name, change] of peerChanges(old, manifest)) {
				if (documentsPeerChange(priorGuide, migration, old.name, name))
					continue;
				const workspace = manifest.private ? old.name : publicScope(old.name);
				problems.push(
					`${dir}: ${name} ${change}. Keep existing peer support or name both \`${workspace}\` and \`${name}\` in a new or updated section of ${guide}.`,
				);
			}
		}
	}
	if (problems.length) throw new Error([...new Set(problems)].join("\n"));
	console.log(
		`Checked installed dependencies across ${packages.length} workspaces and compared peer ranges against ${bases.join(" and ")}.`,
	);
}

if (import.meta.main) await check();
