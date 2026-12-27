import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, expect, it } from "vitest";

const cwd = mkdtempSync(join(tmpdir(), "senly-ci-base-"));
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

git("init", "-q");
git("config", "user.name", "Senly");
git("config", "user.email", "ci@senly.test");
const commit = (name: string) => {
	git("commit", "--allow-empty", "-m", name);
	return git("rev-parse", "HEAD");
};
const before = commit("first");
const parent = commit("second");
commit("third");

type ComparisonEvent =
	| { before: string; forced?: boolean }
	| { pull_request: { base: { sha: string } } };

function resolveBase(event: string, payload: ComparisonEvent) {
	const path = join(cwd, "event.json");
	writeFileSync(path, JSON.stringify(payload));
	return execFileSync(
		"bash",
		[join(import.meta.dirname, "comparison-base.sh")],
		{
			cwd,
			env: {
				...process.env,
				GITHUB_EVENT_NAME: event,
				GITHUB_EVENT_PATH: path,
			},
			encoding: "utf8",
			stdio: "pipe",
		},
	).trim();
}

it("checks the full push when the old tip is available", () => {
	expect(resolveBase("push", { before })).toBe(`BASE_SHA=${before}`);
});

it("uses the parent after a rewrite removes the previous tip", () => {
	const missing = "a".repeat(40);
	expect(resolveBase("push", { forced: true, before: missing })).toBe(
		`BASE_SHA=${parent}`,
	);
	expect(() => resolveBase("push", { before: missing })).toThrow();
});

it("keeps the pull request base even when it is not the parent", () => {
	expect(
		resolveBase("pull_request", { pull_request: { base: { sha: before } } }),
	).toBe(`BASE_SHA=${before}`);
});
