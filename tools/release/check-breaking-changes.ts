import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Commit {
	sha: string;
	subject: string;
	body: string;
}

export const GUIDE_FOLDER = "packages/cli/upgrades";

const BREAKING_SUBJECT = /^\w+(?:\([^)]*\))?!:/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

export const isBreaking = (commit: Commit): boolean =>
	BREAKING_SUBJECT.test(commit.subject) || BREAKING_FOOTER.test(commit.body);

export const guideProblems = (markdown: string, changes: number): string[] => {
	const sections = markdown
		.split(/^## /m)
		.slice(1)
		.filter((section) => section.trim() !== "");
	const problems: string[] = [];
	if (sections.length < changes) {
		problems.push(
			`lists ${sections.length} changes under "## " headings; the release has ${changes} breaking commits`,
		);
	}
	for (const section of sections) {
		const title = section.split("\n", 1)[0]?.trim() ?? "";
		const blocks = (section.match(/^```/gm) ?? []).length / 2;
		if (blocks < 2) {
			problems.push(`"${title}" needs a Before and an After code block`);
		}
		if (!/^Before\b/m.test(section) || !/^After\b/m.test(section)) {
			problems.push(
				`"${title}" needs a line starting Before and a line starting After`,
			);
		}
	}
	return problems;
};

export interface ReleaseCheck {
	version: string;
	commits: Commit[];
	guide: string | null;
}

export const checkRelease = ({
	version,
	commits,
	guide,
}: ReleaseCheck): string[] => {
	const breaking = commits.filter(isBreaking);
	if (breaking.length === 0) return [];
	const path = `${GUIDE_FOLDER}/${version}.md`;
	const list = breaking.map(
		(commit) => `  ${commit.sha.slice(0, 9)} ${commit.subject}`,
	);
	if (guide === null) {
		return [
			`${breaking.length} breaking ${breaking.length === 1 ? "change" : "changes"} in ${version} and no migration guide at ${path}:`,
			...list,
		];
	}
	return guideProblems(guide, breaking.length).map(
		(problem) => `${path} ${problem}`,
	);
};

export const fromMerge = (commit: Commit): Commit => {
	if (!/^Merge pull request #\d+/.test(commit.subject)) return commit;
	const [title = "", ...rest] = commit.body.split("\n");
	return { sha: commit.sha, subject: title.trim(), body: rest.join("\n") };
};

const git = (cwd: string, ...args: string[]): string =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();

export const latestReleaseTag = (
	cwd: string,
	excludeVersion?: string,
): string | null => {
	const ref = git(
		cwd,
		"describe",
		"--tags",
		"--abbrev=0",
		"--always",
		"--match",
		"v[0-9]*.[0-9]*.[0-9]*",
		...(excludeVersion ? ["--exclude", `v${excludeVersion}`] : []),
	);
	return ref.startsWith("v") ? ref : null;
};

export const previousTag = (
	version: string,
	cwd = process.cwd(),
): string | null => latestReleaseTag(cwd, version);

const SEPARATOR = "\u001e";

export const readCommits = (since: string, cwd = process.cwd()): Commit[] =>
	git(
		cwd,
		"log",
		"--first-parent",
		`${since}..HEAD`,
		`--format=%H%x1f%s%x1f%b${SEPARATOR}`,
	)
		.split(SEPARATOR)
		.flatMap((entry) => {
			const trimmed = entry.trim();
			if (trimmed === "") return [];
			const [sha = "", subject = "", body = ""] = trimmed.split("\u001f");
			return [fromMerge({ sha, subject, body })];
		});

const argument = (name: string): string | undefined => {
	const index = process.argv.indexOf(name);
	return index === -1 ? undefined : process.argv[index + 1];
};

const main = (): void => {
	const version = argument("--version");
	if (
		version === undefined ||
		!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
	) {
		console.error("Pass the version to release: --version <major.minor.patch>");
		process.exit(2);
	}
	const since = argument("--since") ?? previousTag(version);
	if (since === null) {
		console.log(
			"No earlier v* release tag; the first release has nothing to upgrade from.",
		);
		return;
	}
	const commits = readCommits(since);
	const path = join(GUIDE_FOLDER, `${version}.md`);
	const problems = checkRelease({
		version,
		commits,
		guide: existsSync(path) ? readFileSync(path, "utf8") : null,
	});
	if (problems.length === 0) {
		const count = commits.filter(isBreaking).length;
		console.log(
			count === 0
				? `No breaking changes since ${since}.`
				: `${count} breaking ${count === 1 ? "change" : "changes"} since ${since}, all covered by ${path}.`,
		);
		return;
	}
	console.error(problems.join("\n"));
	process.exit(1);
};

if (import.meta.main) main();
