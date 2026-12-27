import { readFileSync } from "node:fs";
import { join } from "node:path";

import { loadChangelogConfig, syncGithubRelease } from "changelogen";

import { REPO_ROOT } from "./packages.ts";
import { requireReleaseNotes } from "./release-target.ts";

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

	const body = requireReleaseNotes(
		`v${version}`,
		readFileSync(join(REPO_ROOT, "CHANGELOG.md"), "utf8"),
	);
	const config = await loadChangelogConfig(REPO_ROOT, {
		to: `v${version}`,
		newVersion: version,
	});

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
