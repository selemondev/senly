import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
	comparisonBases,
	documentsPeerChange,
	installationProblems,
	peerChanges,
} from "./dependency-compatibility.ts";

it("rejects a comparison without a real base commit ID", () => {
	for (const sha of [undefined, "", "0".repeat(40), "HEAD^"]) {
		expect(() => comparisonBases(sha, process.cwd())).toThrow("BASE_SHA");
	}
});

it("requires the affected workspace and peer together in a changed migration section", () => {
	const section = (workspace: string, name: string) =>
		`## Upgrade \`${name}\` for \`${workspace}\`\nBefore\n\`\`\`\nold\n\`\`\`\nAfter\n\`\`\`\nnew\n\`\`\``;
	const previous = "# Upgrading to 0.2.0\n" + section("@senly/ui", "react-dom");
	const current = previous + "\n\n" + section("@senlys/react", "react");
	expect(documentsPeerChange("", previous, "@senly/ui", "pg")).toBe(false);
	expect(documentsPeerChange("", previous, "@senly/ui", "react")).toBe(false);
	expect(documentsPeerChange("", previous, "@senly/ui", "react-dom")).toBe(
		true,
	);
	expect(documentsPeerChange(previous, current, "@senly/ui", "react-dom")).toBe(
		false,
	);
	expect(documentsPeerChange(previous, current, "@senly/ui", "react")).toBe(
		false,
	);
	expect(documentsPeerChange(previous, current, "@senly/react", "react")).toBe(
		true,
	);
	expect(
		documentsPeerChange(
			"",
			"## Upgrade `pg` for `@senly/core`",
			"@senly/core",
			"pg",
		),
	).toBe(false);
});

it("protects older consumers even when the current development version fits the new range", () => {
	const previous = {
		name: "@senly/email",
		peerDependencies: { mailersend: "^3.7.0", nodemailer: "^9.0.6 || ^10.0.0" },
	};
	expect([
		...peerChanges(previous, {
			peerDependencies: {
				mailersend: "^3.9.0",
				nodemailer: "^9.0.6 || ^10.0.0 || ^11.0.0",
			},
		}).keys(),
	]).toEqual(["mailersend"]);
});

const changed = (before: string, after: string) =>
	peerChanges(
		{ name: "@senly/email", peerDependencies: { mailersend: before } },
		{ peerDependencies: { mailersend: after } },
	).has("mailersend");

it("detects dropped prereleases at the semver length limit", () => {
	const base = "1.0.0-" + "a".repeat(248);
	expect(changed(`>${base}`, ">=1.0.0")).toBe(true);
	expect(changed(`>${base}`, `>=${base}.0`)).toBe(false);
	expect(changed(`>${base}a`, ">=1.0.0")).toBe(true);
	expect(changed(`>${base}a`, `>=${base}a-`)).toBe(false);
	expect(changed(`>${base}aa`, ">=1.0.0")).toBe(true);
	expect(changed(`>${base}aa`, `>=${base}ab`)).toBe(false);
	expect(changed(`>${base}.9`, ">=1.0.0")).toBe(true);
	expect(changed(`>1.0.0-${"1".repeat(249)}`, ">=1.0.0--")).toBe(true);
	expect(changed(`>${base}.z`, ">=1.0.0")).toBe(true);
	expect(changed(`>1.0.0-${"z".repeat(250)}`, ">=1.0.0")).toBe(false);
});

it("accepts split ranges only when the union preserves all supported versions", () => {
	expect(changed("^3.7.0", ">=3.7.0 <3.9.0 || ^3.9.0")).toBe(false);
	expect(changed("^3.7.0", "^3.9.0 || >=3.7.0 <=3.9.0")).toBe(false);
	expect(changed("^3.7.0", ">=3.7.0 <3.9.0 || >3.9.0 <4")).toBe(true);
	expect(changed("*", "<=1.2.3 || >=1.2.5")).toBe(true);
	expect(changed("*", ">=1.0.0")).toBe(true);
	expect(changed(">=1.0.0-beta", ">=1.0.0")).toBe(true);
	expect(changed(">=1.0.0-beta", ">=1.0.0-beta <1.0.0 || >=1")).toBe(false);
	expect(changed(">1.0.0-beta", ">=1.0.0-rc")).toBe(true);
});

it("flags removed peers and new installation requirements", () => {
	const changes = peerChanges(
		{
			name: "@senly/core",
			peerDependencies: { mysql2: "^3.25.0", pg: "^8.23.1" },
			optionalPeers: ["mysql2", "pg"],
		},
		{
			peerDependencies: { mysql2: "^3.25.0", bullmq: "^6", ioredis: "^6" },
			peerDependenciesMeta: { ioredis: { optional: true } },
		},
	);
	expect([...changes.keys()].sort()).toEqual(["bullmq", "mysql2", "pg"]);
});

it("checks installed peers and the compiler used to load bundled docs, while allowing absent optional peers", () => {
	const dir = mkdtempSync(join(tmpdir(), "senly-deps-"));
	try {
		for (const [name, pkg] of Object.entries({
			typescript: { version: "7.1.0-beta" },
			"fumadocs-twoslash": {
				version: "4.0.8",
				dependencies: { typescript: "^7.1.2" },
			},
			"@solana-program/token": { version: "0.19.0" },
		})) {
			const path = join(dir, "node_modules", name);
			mkdirSync(path, { recursive: true });
			writeFileSync(join(path, "package.json"), JSON.stringify(pkg));
		}
		const problems = installationProblems(dir, {
			devDependencies: {
				"@solana-program/token": "0.19.0",
				typescript: "7.1.0-beta",
			},
			peerDependencies: { "@solana-program/token": "^0.18.0", pg: "^8" },
			peerDependenciesMeta: { pg: { optional: true } },
		});
		expect(problems).toHaveLength(2);
		expect(problems).toContainEqual(
			expect.stringContaining("@solana-program/token@^0.18.0"),
		);
		expect(problems).toContainEqual(
			expect.stringContaining("fumadocs-twoslash needs TypeScript ^7.1.2"),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
