import { compareVersions, parseVersion } from "./version";

export interface Codemod {
	id: string;
	summary: string;
	transform(source: string, path: string): string;
}

export interface Release {
	version: string;
	codemods: readonly Codemod[];
}

export const RELEASES: readonly Release[] = [
	{ version: "2.0.0", codemods: [] },
];

export const GUIDE_FOLDER = "packages/cli/upgrades";

export const guideUrl = (version: string): string =>
	`https://github.com/selemondev/senly/blob/main/${GUIDE_FOLDER}/${version}.md`;

export const releasesBetween = (
	releases: readonly Release[],
	from: string,
	to: string,
): Release[] => {
	const lower = parseVersion(from);
	const upper = parseVersion(to);
	if (lower === null || upper === null) return [];
	const inRange: { release: Release; at: NonNullable<typeof lower> }[] = [];
	for (const release of releases) {
		const at = parseVersion(release.version);
		if (at === null) continue;
		if (compareVersions(at, lower) > 0 && compareVersions(at, upper) <= 0) {
			inRange.push({ release, at });
		}
	}
	return inRange
		.toSorted((a, b) => compareVersions(a.at, b.at))
		.map(({ release }) => release);
};
