import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import pkg from "../../package.json" with { type: "json" };
import createUpgrade, {
	createUpgradeCommand,
} from "../../src/commands/upgrade";
import { defineCommand } from "../../src/framework/command";
import type { Codemod, Release } from "../../src/upgrade/releases";
import { fakePrompts, runMain } from "../support/cli";

const rename: Codemod = {
	id: "rename-price-id",
	summary: "Rename priceId to price",
	transform: (source) => source.replaceAll("priceId:", "price:"),
};

const RELEASES: Release[] = [
	{ version: "1.1.0", codemods: [rename] },
	{ version: "3.0.0", codemods: [] },
];

const rootFor = (releases: Release[]) =>
	defineCommand({
		name: "senly",
		summary: "test root",
		commands: {
			upgrade: {
				summary: "Upgrade",
				load: async () => createUpgradeCommand(releases),
			},
		},
	});

const BEFORE = `import { createSenly } from "@senly/core";\nexport const price = { priceId: "p_1" };\n`;
const AFTER = `import { createSenly } from "@senly/core";\nexport const price = { price: "p_1" };\n`;

const dirs: string[] = [];

const app = async (
	version: string | null,
	files: Record<string, string> = { "src/billing.ts": BEFORE },
): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-upgrade-cmd-"));
	dirs.push(dir);
	await writeFile(join(dir, "package.json"), "{}");
	if (version !== null) {
		await mkdir(join(dir, "node_modules/@senly/core"), { recursive: true });
		await writeFile(
			join(dir, "node_modules/@senly/core/package.json"),
			JSON.stringify({ version }),
		);
	}
	for (const [path, content] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), content);
	}
	return dir;
};

const upgrade = (
	dir: string,
	args: string[],
	options: Parameters<typeof runMain>[1] = {},
) =>
	runMain(["upgrade", "--cwd", dir, ...args], {
		...options,
		root: rootFor(RELEASES),
	});

const read = (dir: string, path = "src/billing.ts") =>
	readFile(join(dir, path), "utf8");

afterEach(async () => {
	for (const dir of dirs.splice(0))
		await rm(dir, { recursive: true, force: true });
});

describe("upgrade", () => {
	it("--dry-run shows the diff and the guide and changes nothing", async () => {
		const dir = await app("1.0.0");

		const run = await upgrade(dir, ["--to", "2.0.0", "--dry-run", "--json"]);

		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toMatchObject({
			upgrade: {
				from: "1.0.0",
				to: "2.0.0",
				dryRun: true,
				releases: [
					{
						version: "1.1.0",
						guide:
							"https://github.com/selemondev/senly/blob/main/packages/cli/upgrades/1.1.0.md",
						codemods: ["rename-price-id"],
					},
				],
				files: [{ path: "src/billing.ts", codemods: ["rename-price-id"] }],
			},
			outcome: "planned",
		});
		expect(await read(dir)).toBe(BEFORE);
	});

	it("shows the changed lines on stderr in text mode", async () => {
		const dir = await app("1.0.0");

		const run = await upgrade(dir, ["--to", "2.0.0", "--dry-run"]);

		const err = stripVTControlCharacters(run.stderr);
		expect(err).toContain("src/billing.ts");
		expect(err).toContain('- export const price = { priceId: "p_1" };');
		expect(err).toContain('+ export const price = { price: "p_1" };');
		expect(err).toContain("Dry run. Nothing was changed.");
		expect(run.stdout).toBe("");
	});

	it("refuses to rewrite without --yes when nobody can be asked", async () => {
		const dir = await app("1.0.0");

		const run = await upgrade(dir, ["--to", "2.0.0", "--json"]);

		expect(run.code).toBe(2);
		expect(run.stdout).toBe("");
		expect(JSON.parse(run.stderr.trim())).toMatchObject({
			status: "action_required",
			reason: "confirmation_required",
			data: { effects: [{ path: "src/billing.ts" }] },
		});
		expect(await read(dir)).toBe(BEFORE);
	});

	it("rewrites the files with --yes and reports the outcome", async () => {
		const dir = await app("1.0.0");

		const run = await upgrade(dir, ["--to", "2.0.0", "--yes", "--json"]);

		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toMatchObject({
			outcome: "upgraded",
			upgrade: { files: [{ path: "src/billing.ts" }] },
		});
		expect(await read(dir)).toBe(AFTER);

		const again = await upgrade(dir, ["--to", "2.0.0", "--yes", "--json"]);
		expect(JSON.parse(again.stdout)).toMatchObject({ outcome: "unchanged" });
	});

	it("asks on a terminal and rewrites on yes", async () => {
		const dir = await app("1.0.0");
		const { prompts, asked } = fakePrompts([true]);

		const run = await upgrade(dir, ["--to", "2.0.0"], {
			terminal: true,
			prompts,
		});

		expect(run.code).toBe(0);
		expect(asked.map((ask) => ask.message)).toEqual(["Rewrite 1 file?"]);
		expect(run.stderr).toContain("Rename priceId to price");
		expect(run.stderr).toMatch(/Rewrites\s+1 file/);
		expect(await read(dir)).toBe(AFTER);
	});

	it("leaves the files alone when the answer is no", async () => {
		const dir = await app("1.0.0");
		const { prompts } = fakePrompts([false]);

		const run = await upgrade(dir, ["--to", "2.0.0"], {
			terminal: true,
			prompts,
		});

		expect(run.code).toBe(130);
		expect(await read(dir)).toBe(BEFORE);
	});

	it("skips releases past --to and at or below the installed version", async () => {
		const dir = await app("1.1.0");

		const run = await upgrade(dir, ["--to", "2.0.0", "--yes", "--json"]);

		expect(JSON.parse(run.stdout)).toMatchObject({
			outcome: "unchanged",
			upgrade: { releases: [], files: [] },
		});
		expect(await read(dir)).toBe(BEFORE);
	});

	it("reports unchanged when the app is already at the target", async () => {
		const dir = await app("2.0.0");

		const run = await upgrade(dir, ["--to", "2.0.0", "--json"]);

		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toMatchObject({ outcome: "unchanged" });
	});

	it("reports unchanged, with the guide, when no file needs a rewrite", async () => {
		const dir = await app("1.0.0", { "src/billing.ts": AFTER });

		const run = await upgrade(dir, ["--to", "2.0.0", "--json"]);

		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toMatchObject({
			outcome: "unchanged",
			upgrade: { releases: [{ version: "1.1.0" }], files: [] },
		});
	});

	it("leaves node_modules alone", async () => {
		const dir = await app("1.0.0", {
			"src/billing.ts": AFTER,
			"node_modules/dep/index.js": BEFORE,
		});

		const run = await upgrade(dir, ["--to", "2.0.0", "--yes", "--json"]);

		expect(JSON.parse(run.stdout)).toMatchObject({ outcome: "unchanged" });
		expect(await read(dir, "node_modules/dep/index.js")).toBe(BEFORE);
	});

	it("reads the installed version from --from when @senly/core is missing", async () => {
		const dir = await app(null);

		const run = await upgrade(dir, [
			"--from",
			"1.0.0",
			"--to",
			"2.0.0",
			"--yes",
			"--json",
		]);

		expect(JSON.parse(run.stdout)).toMatchObject({ outcome: "upgraded" });
		expect(await read(dir)).toBe(AFTER);
	});

	it("fails with core_not_found when no version is known", async () => {
		const dir = await app(null);

		const run = await upgrade(dir, ["--json"]);

		expect(run.code).toBe(1);
		expect(JSON.parse(run.stderr.trim())).toMatchObject({
			status: "error",
			reason: "core_not_found",
		});
	});

	it("reports every invalid version at once", async () => {
		const dir = await app("1.0.0");

		const run = await upgrade(dir, ["--from", "x", "--to", "y", "--json"]);

		expect(run.code).toBe(2);
		expect(JSON.parse(run.stderr.trim())).toMatchObject({
			reason: "invalid_version",
			data: { options: ["--from", "--to"] },
		});
	});

	it("defaults --to to the CLI version", async () => {
		const dir = await app(pkg.version);

		const run = await runMain(["upgrade", "--cwd", dir, "--json"]);

		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout)).toMatchObject({
			outcome: "unchanged",
			upgrade: { from: pkg.version, to: pkg.version, releases: [] },
		});
		expect(createUpgrade.name).toBe("upgrade");
	});

	it("links the provider migration without changing the pinned API or choosing providers", async () => {
		const source =
			'export const billing = createSenly({ version: "2026-11-26", database, redis });';
		const dir = await app("0.2.1", { "src/billing.ts": source });
		const run = await runMain([
			"upgrade",
			"--cwd",
			dir,
			"--to",
			"0.3.0",
			"--yes",
			"--json",
		]);

		expect(run.code).toBe(0);
		expect(JSON.parse(run.stdout).upgrade).toMatchObject({
			releases: [
				{
					version: "0.3.0",
					guide:
						"https://github.com/selemondev/senly/blob/main/packages/cli/upgrades/0.3.0.md",
				},
			],
			files: [],
		});
		expect(await read(dir)).toBe(source);
	});

	it("pins unversioned calls and reports dynamic options for review", async () => {
		const dir = await app("1.0.0", {
			"src/unrelated.ts": [
				'import { DEFAULT_VERSION } from "@senly/core";',
				'import { createSenly } from "./local";',
				"export const custom = createSenly({ label: DEFAULT_VERSION });",
			].join("\n"),
			"src/billing.ts": [
				'import { createSenly } from "@senlys/core";',
				"export const billing = createSenly({ database, redis });",
				"export const configured = createSenly({ version, database, redis });",
				"export const shared = createSenly({ ...options, redis });",
				"export const computed = createSenly({ [key]: value, database, redis });",
			].join("\r\n"),
		});
		const run = await runMain([
			"upgrade",
			"--cwd",
			dir,
			"--to",
			"2.0.0",
			"--yes",
			"--json",
		]);
		expect(run.code).toBe(0);
		const { upgrade } = JSON.parse(run.stdout);
		expect(upgrade.files).toEqual([
			{ path: "src/billing.ts", codemods: ["pin-api-version"] },
		]);
		expect(upgrade.notices).toMatchObject([
			{ codemod: "pin-api-version", line: 4 },
			{ codemod: "pin-api-version", line: 5 },
		]);
		expect(await read(dir)).toBe(
			[
				'import { createSenly } from "@senlys/core";',
				'export const billing = createSenly({ version: "2026-11-26", database, redis });',
				"export const configured = createSenly({ version, database, redis });",
				"export const shared = createSenly({ ...options, redis });",
				"export const computed = createSenly({ [key]: value, database, redis });",
			].join("\r\n"),
		);
	});

	it("removes options.secret without printing its value and flags pinned 2026-08-27 on a fixture billing setup", async () => {
		const leakedSecret = "whsec_never_print_this_secret_value_88421";
		const fixture = [
			'import { createSenly } from "@senly/core";',
			"",
			"export const billing = createSenly({",
			'\tbaseURL: "https://billing.example.com",',
			'\tversion: "2026-08-27",',
			`\tsecret: "${leakedSecret}",`,
			"\tdatabase: pool,",
			"\tredis,",
			"});",
			"",
		].join("\n");
		const dir = await app("1.0.0", { "src/billing.ts": fixture });

		const dryRun = await runMain([
			"upgrade",
			"--cwd",
			dir,
			"--from",
			"1.0.0",
			"--to",
			"2.0.0",
			"--dry-run",
		]);
		expect(dryRun.code).toBe(0);
		const dryErr = stripVTControlCharacters(dryRun.stderr);
		expect(dryErr).not.toContain(leakedSecret);
		expect(dryRun.stdout).not.toContain(leakedSecret);
		expect(dryErr).toContain('secret: "[redacted]"');
		expect(dryErr).toContain("SENLY_SECRET");
		expect(dryErr).toContain("2026-08-27");
		expect(dryErr).toContain("2026-11-26");

		const applied = await runMain([
			"upgrade",
			"--cwd",
			dir,
			"--from",
			"1.0.0",
			"--to",
			"2.0.0",
			"--yes",
		]);
		expect(applied.code).toBe(0);
		const appliedErr = stripVTControlCharacters(applied.stderr);
		expect(appliedErr).not.toContain(leakedSecret);
		expect(applied.stdout).not.toContain(leakedSecret);
		expect(appliedErr).toContain("SENLY_SECRET");
		expect(appliedErr).toContain("2026-08-27");

		const rewritten = await read(dir);
		expect(rewritten).not.toContain("secret:");
		expect(rewritten).not.toContain(leakedSecret);
		expect(rewritten).toContain('TODO(senly 2.0.0): API version "2026-08-27"');
		expect(rewritten).toContain('version: "2026-08-27"');
	});

	it("never leaks shorthand secret bindings in diff context and keeps notices from unchanged flagged files", async () => {
		const leakedSecret = "whsec_shorthand_neighbor_secret_77331";
		const dir = await app("1.0.0", {
			"src/a.ts": [
				'import { createSenly } from "@senly/core";',
				`const secret = "${leakedSecret}";`,
				"export const a = createSenly({",
				"\tdatabase: pool,",
				"\tredis,",
				"\tsecret,",
				"});",
				"",
			].join("\n"),
			"src/b.ts": [
				'import { createSenly } from "@senly/core";',
				"export const b = createSenly({",
				'\t// TODO(senly 2.0.0): API version "2026-08-27" was removed. Update to "2026-11-26".',
				'\tversion: "2026-08-27",',
				"\tdatabase: pool,",
				"\tredis,",
				"});",
				"",
			].join("\n"),
		});

		const dryRun = await runMain([
			"upgrade",
			"--cwd",
			dir,
			"--from",
			"1.0.0",
			"--to",
			"2.0.0",
			"--dry-run",
		]);
		expect(dryRun.code).toBe(0);
		const err = stripVTControlCharacters(dryRun.stderr);
		expect(err).not.toContain(leakedSecret);
		expect(dryRun.stdout).not.toContain(leakedSecret);
		expect(err).toContain("src/a.ts");
		expect(err).toContain("SENLY_SECRET");
		expect(err).toContain("src/b.ts");
		expect(err).toContain("2026-08-27");
	});
});
