import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
	determineSemverChange,
	generateMarkDown,
	loadChangelogConfig,
	parseCommits,
	type SemverBumpType,
} from "changelogen";

import {
	checkRelease,
	GUIDE_FOLDER,
	latestReleaseTag,
	readCommits,
} from "./check-breaking-changes.ts";
import { firstCommitHash, readRawGitCommits } from "./git-commits.ts";
import { type Manifest, publishablePackages, REPO_ROOT } from "./packages.ts";

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export const incrementSemver = (
	current: string,
	bump: SemverBumpType,
	preid = "next",
): string => {
	const match = SEMVER_RE.exec(current);
	if (!match) {
		throw new Error(`Invalid semantic version "${current}"`);
	}
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	const prerelease = match[4];

	switch (bump) {
		case "major":
			return `${major + 1}.0.0`;
		case "minor":
			return `${major}.${minor + 1}.0`;
		case "patch":
			return prerelease !== undefined
				? `${major}.${minor}.${patch}`
				: `${major}.${minor}.${patch + 1}`;
		case "premajor":
			return `${major + 1}.0.0-${preid}.0`;
		case "preminor":
			return `${major}.${minor + 1}.0-${preid}.0`;
		case "prepatch":
			return `${major}.${minor}.${patch + 1}-${preid}.0`;
		case "prerelease": {
			if (prerelease !== undefined) {
				const parts = prerelease.split(".");
				const last = parts.at(-1);
				if (last !== undefined && /^\d+$/.test(last)) {
					return `${major}.${minor}.${patch}-${[...parts.slice(0, -1), String(Number(last) + 1)].join(".")}`;
				}
				return `${major}.${minor}.${patch}-${prerelease}.0`;
			}
			return `${major}.${minor}.${patch + 1}-${preid}.0`;
		}
	}
};

export const replaceManifestVersion = (
	raw: string,
	nextVersion: string,
): string => {
	const updated = raw.replace(
		/("version"\s*:\s*")([^"]+)(")/,
		`$1${nextVersion}$3`,
	);
	if (updated === raw && !raw.includes(`"version": "${nextVersion}"`)) {
		throw new Error('Manifest does not contain a "version" field');
	}
	return updated;
};

export const prependChangelogSection = (
	existing: string,
	section: string,
): string => {
	const cleanSection = section.trim();
	if (existing.trim() === "") {
		return `# Changelog\n\n${cleanSection}\n`;
	}
	const headerMatch = /^# Changelog\r?\n+/i.exec(existing);
	if (headerMatch) {
		const rest = existing.slice(headerMatch[0].length).trimStart();
		return `# Changelog\n\n${cleanSection}\n\n${rest}`;
	}
	return `# Changelog\n\n${cleanSection}\n\n${existing.trimStart()}`;
};

interface CliFlags {
	dryRun: boolean;
	commit: boolean;
	tag: boolean;
	bumpType: SemverBumpType | undefined;
	preid: string;
	explicitVersion: string | undefined;
}

const parseFlags = (argv: string[]): CliFlags => {
	const flags: CliFlags = {
		dryRun: false,
		commit: true,
		tag: true,
		bumpType: undefined,
		preid: "next",
		explicitVersion: undefined,
	};

	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index];
		if (token === "--dry-run") {
			flags.dryRun = true;
		} else if (token === "--no-commit") {
			flags.commit = false;
			flags.tag = false;
		} else if (token === "--no-tag") {
			flags.tag = false;
		} else if (token === "--patch") {
			flags.bumpType = "patch";
		} else if (token === "--minor") {
			flags.bumpType = "minor";
		} else if (token === "--major") {
			flags.bumpType = "major";
		} else if (token === "--prerelease") {
			flags.bumpType = "prerelease";
			const next = argv[index + 1];
			if (next !== undefined && !next.startsWith("-")) {
				flags.preid = next;
				index += 1;
			}
		} else if (token === "--version") {
			const next = argv[index + 1];
			if (next === undefined || !SEMVER_RE.test(next)) {
				throw new Error(
					"Pass a valid semantic version after --version (for example 0.1.0)",
				);
			}
			flags.explicitVersion = next;
			index += 1;
		} else {
			throw new Error(`Unknown flag "${token}"`);
		}
	}

	return flags;
};

const git = (...args: string[]): string =>
	execFileSync("git", args, {
		cwd: REPO_ROOT,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

async function releaseChanges(cwd: string, lastTag: string | null) {
	const compareFrom = lastTag ?? firstCommitHash(cwd);
	const config = await loadChangelogConfig(cwd, {
		from: compareFrom,
		to: "HEAD",
	});
	const rawCommits = readRawGitCommits(lastTag ?? undefined, config.to, cwd);
	const commits = parseCommits(rawCommits, config);

	const inferredBump = determineSemverChange(commits, config) ?? "patch";
	return { config, commits, inferredBump, atTag: rawCommits.length === 0 };
}

export async function peerGuideVersion(currentVersion: string, cwd: string) {
	const lastTag = latestReleaseTag(cwd);
	if (lastTag !== `v${currentVersion}`) return currentVersion;
	const { atTag, inferredBump } = await releaseChanges(cwd, lastTag);
	return atTag ? currentVersion : incrementSemver(currentVersion, inferredBump);
}

const main = async (): Promise<void> => {
	const flags = parseFlags(process.argv.slice(2));
	if (!flags.dryRun) {
		const status = git("status", "--porcelain");
		if (status !== "") {
			throw new Error(
				"Working tree has uncommitted changes. Commit or stash them before running a release.",
			);
		}
	}

	const rootManifestPath = join(REPO_ROOT, "package.json");
	// SAFETY: root package.json is a valid workspace manifest object.
	const rootManifest = JSON.parse(
		readFileSync(rootManifestPath, "utf8"),
	) as Manifest;
	const currentVersion = rootManifest.version ?? "0.0.0";
	const packages = publishablePackages(REPO_ROOT);

	const lastTag = latestReleaseTag(REPO_ROOT);
	const { config, commits, inferredBump } = await releaseChanges(
		REPO_ROOT,
		lastTag,
	);
	const nextVersion =
		flags.explicitVersion ??
		incrementSemver(
			currentVersion,
			flags.bumpType ?? inferredBump,
			flags.preid,
		);

	if (lastTag !== null) {
		const guidePath = join(REPO_ROOT, GUIDE_FOLDER, `${nextVersion}.md`);
		const problems = checkRelease({
			version: nextVersion,
			commits: readCommits(lastTag, REPO_ROOT),
			guide: existsSync(guidePath) ? readFileSync(guidePath, "utf8") : null,
		});
		if (problems.length > 0) {
			throw new Error(problems.join("\n"));
		}
	}

	config.newVersion = nextVersion;
	const markdown = await generateMarkDown(
		commits.filter(({ type }) => config.types[type] !== false),
		config,
	);

	const manifestPaths = [
		"package.json",
		...packages.map((pkg) => `${pkg.dir}/package.json`),
	];

	if (flags.dryRun) {
		console.log(`Current version: ${currentVersion}`);
		console.log(`Next version:    ${nextVersion}`);
		console.log(`Previous tag:    ${lastTag || "(none)"}`);
		console.log(`Commits parsed:  ${commits.length}`);
		console.log(`Packages synced: ${packages.length}`);
		console.log("\n--- Changelog preview ---\n");
		console.log(markdown);
		return;
	}

	for (const relativePath of manifestPaths) {
		const absolutePath = join(REPO_ROOT, relativePath);
		const raw = readFileSync(absolutePath, "utf8");
		writeFileSync(absolutePath, replaceManifestVersion(raw, nextVersion));
	}

	const changelogPath = join(REPO_ROOT, "CHANGELOG.md");
	const existingChangelog = existsSync(changelogPath)
		? readFileSync(changelogPath, "utf8")
		: "";
	writeFileSync(
		changelogPath,
		prependChangelogSection(existingChangelog, markdown),
	);

	if (flags.commit) {
		const tagName = `v${nextVersion}`;
		git("add", "CHANGELOG.md", ...manifestPaths);
		git("commit", "-m", `chore(release): ${tagName}`);
		if (flags.tag) {
			git("tag", "-a", tagName, "-m", tagName);
		}
		console.log(
			`Prepared lockstep release ${tagName} across ${packages.length} packages.`,
		);
		console.log("Push the commit and tag to trigger publishing:");
		console.log("  git push origin HEAD --follow-tags");
	} else {
		console.log(
			`Updated ${packages.length} package manifests and CHANGELOG.md to ${nextVersion}.`,
		);
	}
};

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
