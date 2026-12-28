import {
	FLAG_PINNED_API_VERSION,
	PIN_API_VERSION,
	REMOVE_OPTIONS_SECRET,
} from "./codemods";
import { compareVersions, parseVersion } from "./version";

export interface CodemodNotice {
	codemod: string;
	level: "info" | "warn";
	file: string;
	line?: number;
	message: string;
}

export interface Codemod {
	id: string;
	summary: string;
	transform(source: string, path: string): string;
	redactBefore?(source: string): string;
	redactDiff?(before: string, after: string): { before: string; after: string };
	notices?(before: string, after: string, file: string): CodemodNotice[];
}

export interface Release {
	version: string;
	codemods: readonly Codemod[];
}

export const RELEASES: readonly Release[] = [
	{ version: "0.3.0", codemods: [] },
	{
		version: "2.0.0",
		codemods: [REMOVE_OPTIONS_SECRET, PIN_API_VERSION, FLAG_PINNED_API_VERSION],
	},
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
