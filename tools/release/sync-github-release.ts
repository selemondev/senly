import {
	generateMarkDown,
	loadChangelogConfig,
	parseCommits,
	syncGithubRelease,
} from "changelogen";

import { previousTag } from "./check-breaking-changes.ts";
import { firstCommitHash, readRawGitCommits } from "./git-commits.ts";
import { REPO_ROOT } from "./packages.ts";

const argument = (name: string): string | undefined => {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
};

const main = async (): Promise<void> => {
	const version = argument("--version");
	if (
		version === undefined ||
		!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
	) {
		console.error("Pass --version <major.minor.patch>");
		process.exit(2);
	}

	const lastTag = previousTag(version, REPO_ROOT);
	const compareFrom = lastTag ?? firstCommitHash(REPO_ROOT);
	const config = await loadChangelogConfig(REPO_ROOT, {
		from: compareFrom,
		to: `v${version}`,
		newVersion: version,
	});
	const rawCommits = readRawGitCommits(
		lastTag ?? undefined,
		config.to,
		REPO_ROOT,
	);
	const commits = parseCommits(rawCommits, config);
	const body = await generateMarkDown(commits, config);

	const result = await syncGithubRelease(config, {
		version,
		body,
	});
	if (result.error !== undefined) {
		throw new Error(`Failed to sync GitHub Release: ${String(result.error)}`);
	}
	console.log(`Synced GitHub Release v${version} (${result.status})`);
};

if (import.meta.main) {
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
}
