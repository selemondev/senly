import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import manifest from "../../package.json" with { type: "json" };
import { comparisonBases } from "../ci/dependency-compatibility.ts";
import {
	type Commit,
	checkRelease,
	fromMerge,
	guideProblems,
	isBreaking,
	previousTag,
} from "./check-breaking-changes.ts";
import { REPO_ROOT } from "./packages.ts";
import { incrementSemver, peerGuideVersion } from "./release-version.ts";

const commit = (subject: string, body = ""): Commit => ({
	sha: "0123456789abcdef",
	subject,
	body,
});

const GUIDE = [
	"# Upgrading to 2.0.0",
	"",
	"## Checkout price field",
	"",
	"Before",
	"",
	"```ts",
	"checkout({ priceId });",
	"```",
	"",
	"After",
	"",
	"```ts",
	"checkout({ price });",
	"```",
	"",
].join("\n");

describe("isBreaking", () => {
	it.each([
		["feat!: rename priceId", ""],
		["fix(cli)!: drop --plan", ""],
		["feat: rename priceId", "BREAKING CHANGE: priceId is now price"],
		["feat: rename priceId", "Why.\n\nBREAKING-CHANGE: priceId is now price"],
	])("flags %s", (subject, body) => {
		expect(isBreaking(commit(subject, body))).toBe(true);
	});

	it.each([
		["feat: add price", ""],
		["fix: handle a breaking! word", ""],
		["feat: x", "mentions BREAKING CHANGE: inside a sentence"],
	])("passes %s", (subject, body) => {
		expect(isBreaking(commit(subject, body))).toBe(false);
	});
});

describe("checkRelease", () => {
	it("passes a release with no breaking commit and no guide", () => {
		expect(
			checkRelease({
				version: "1.1.0",
				commits: [commit("feat: add")],
				guide: null,
			}),
		).toEqual([]);
	});

	it("refuses a breaking commit without a guide and names the commit", () => {
		const problems = checkRelease({
			version: "2.0.0",
			commits: [commit("feat!: rename priceId")],
			guide: null,
		});

		expect(problems.join("\n")).toContain(
			"no migration guide at packages/cli/upgrades/2.0.0.md",
		);
		expect(problems.join("\n")).toContain("012345678 feat!: rename priceId");
	});

	it("passes when the guide lists the change with before and after code", () => {
		expect(
			checkRelease({
				version: "2.0.0",
				commits: [commit("feat!: rename priceId")],
				guide: GUIDE,
			}),
		).toEqual([]);
	});

	it("refuses a guide with fewer changes than breaking commits", () => {
		const problems = checkRelease({
			version: "2.0.0",
			commits: [commit("feat!: a"), commit("fix!: b")],
			guide: GUIDE,
		});

		expect(problems).toEqual([
			'packages/cli/upgrades/2.0.0.md lists 1 changes under "## " headings; the release has 2 breaking commits',
		]);
	});
});

describe("guideProblems", () => {
	it("asks for both code blocks and both labels in each change", () => {
		const problems = guideProblems(
			"## Checkout price field\n\nRename it.\n",
			1,
		);

		expect(problems).toEqual([
			'"Checkout price field" needs a Before and an After code block',
			'"Checkout price field" needs a line starting Before and a line starting After',
		]);
	});
});

describe("fromMerge", () => {
	it("reads the pull request title from a merge commit body", () => {
		const merged = fromMerge(
			commit(
				"Merge pull request #161 from a/b",
				"feat(ui)!: add toasts\n\nMore.",
			),
		);

		expect(merged.subject).toBe("feat(ui)!: add toasts");
		expect(isBreaking(merged)).toBe(true);
	});

	it("leaves other commits as they are", () => {
		const plain = commit("feat: add", "body");

		expect(fromMerge(plain)).toBe(plain);
	});
});

describe("release tags", () => {
	const repo = mkdtempSync(join(tmpdir(), "senly-release-tags-"));
	const emptyRepo = mkdtempSync(join(tmpdir(), "senly-release-empty-"));
	const peerRepo = mkdtempSync(join(tmpdir(), "senly-release-peers-"));
	const planningRepo = mkdtempSync(join(tmpdir(), "senly-release-plan-"));
	const git = (cwd: string, ...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=Senly", "-c", "user.email=release@senly.test", ...args],
			{ cwd, stdio: "ignore" },
		);
	const release = (tag: string) => {
		git(repo, "commit", "--allow-empty", "-m", `chore(release): ${tag}`);
		git(repo, "tag", tag);
	};
	git(repo, "init", "-q");
	release("v1.0.0");
	release("vendor-snapshot");
	release("v1.1.0");
	git(emptyRepo, "init", "-q");
	git(emptyRepo, "commit", "--allow-empty", "-m", "chore: init");

	afterAll(() => {
		rmSync(repo, { recursive: true, force: true });
		rmSync(emptyRepo, { recursive: true, force: true });
		rmSync(peerRepo, { recursive: true, force: true });
		rmSync(planningRepo, { recursive: true, force: true });
	});

	it("skips the tag being released and non-release tags", () => {
		expect(previousTag("1.1.0", repo)).toBe("v1.0.0");
	});

	it("returns the latest release tag when the next release is not tagged yet", () => {
		expect(previousTag("1.2.0", repo)).toBe("v1.1.0");
	});

	it("returns null before the first release tag", () => {
		expect(previousTag("0.1.0", emptyRepo)).toBeNull();
	});

	it("checks peer changes against the branch base and the latest release when one exists", () => {
		const base = "a".repeat(40);
		expect(comparisonBases(base, emptyRepo)).toEqual([base]);
		expect(comparisonBases(base, repo)).toEqual([base, "v1.1.0"]);
	});

	it("checks peer changes against the upcoming release until the manifest is bumped", async () => {
		git(peerRepo, "init", "-q");
		git(peerRepo, "commit", "--allow-empty", "-m", "chore: init");
		git(peerRepo, "tag", "v1.0.0");
		expect(await peerGuideVersion("1.0.0", peerRepo)).toBe("1.0.0");
		git(peerRepo, "commit", "--allow-empty", "-m", "feat: add a provider");
		expect(await peerGuideVersion("1.0.0", peerRepo)).toBe("1.1.0");
		expect(await peerGuideVersion("2.0.0", peerRepo)).toBe("2.0.0");
	});

	it("previews only the fix after the current manifest tag", () => {
		const tag = `v${manifest.version}`;
		const record = (subject: string) =>
			git(planningRepo, "commit", "--allow-empty", "-m", subject);
		git(planningRepo, "init", "-q");
		record("feat!: remove legacy checkout");
		git(planningRepo, "tag", tag);
		record("fix: correct invoice rounding");

		const output = execFileSync(
			"bun",
			["tools/release/release-version.ts", "--dry-run"],
			{
				cwd: REPO_ROOT,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_DIR: join(planningRepo, ".git"),
					GIT_WORK_TREE: planningRepo,
				},
			},
		);

		const preview = output.replace(/\s+/g, " ");
		expect(preview).toContain(`Previous tag: ${tag}`);
		expect(preview).toContain(
			`Next version: ${incrementSemver(manifest.version, "patch")}`,
		);
		expect(output).toContain("invoice rounding");
		expect(output).not.toContain("legacy checkout");
	});
});
