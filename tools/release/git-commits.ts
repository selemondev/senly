import { execFileSync } from "node:child_process";

import type { RawGitCommit } from "changelogen";

const RECORD_SEPARATOR = "\u001e";
const FIELD_SEPARATOR = "\u001f";
const MAX_BUFFER = 64 * 1024 * 1024;

export const firstCommitHash = (cwd: string): string =>
	execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	})
		.trim()
		.split("\n")[0] ?? "";

export const readRawGitCommits = (
	from: string | undefined,
	to: string,
	cwd: string,
): RawGitCommit[] => {
	const range = from !== undefined && from !== "" ? `${from}..${to}` : to;
	const output = execFileSync(
		"git",
		[
			"--no-pager",
			"log",
			range,
			`--pretty=%s%x1f%h%x1f%an%x1f%ae%x1f%b${RECORD_SEPARATOR}`,
		],
		{
			cwd,
			encoding: "utf8",
			maxBuffer: MAX_BUFFER,
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

	return output.split(RECORD_SEPARATOR).flatMap((entry) => {
		const trimmed = entry.trim();
		if (trimmed === "") return [];
		const [message = "", shortHash = "", name = "", email = "", body = ""] =
			trimmed.split(FIELD_SEPARATOR);
		return [{ message, shortHash, author: { name, email }, body }];
	});
};
