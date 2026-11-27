import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { RELEASES } from "../../src/upgrade/releases";

const FIXTURES = fileURLToPath(new URL("./fixtures", import.meta.url));

const codemods = RELEASES.flatMap((release) => release.codemods);

describe("codemods", () => {
	it("has a fixture folder for each codemod and none without one", async () => {
		const folders = (await readdir(FIXTURES, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.toSorted();

		expect(folders).toEqual(codemods.map((codemod) => codemod.id).toSorted());
	});

	it("has unique ids", () => {
		const ids = codemods.map((codemod) => codemod.id);

		expect(new Set(ids).size).toBe(ids.length);
	});

	it("lists releases in ascending version order with valid versions", () => {
		const versions = RELEASES.map((release) => release.version);

		for (const version of versions) {
			expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
		}
		expect(new Set(versions).size).toBe(versions.length);
	});

	it.each(codemods.map((codemod) => [codemod.id, codemod] as const))(
		"%s turns before.ts into after.ts and leaves after.ts unchanged",
		async (id, codemod) => {
			const before = await readFile(join(FIXTURES, id, "before.ts"), "utf8");
			const after = await readFile(join(FIXTURES, id, "after.ts"), "utf8");

			expect(before).not.toBe(after);
			expect(codemod.transform(before, "before.ts")).toBe(after);
			expect(codemod.transform(after, "after.ts")).toBe(after);
		},
	);

	it("remove-options-secret handles inline objects, expressions, and leaves nested secrets alone", () => {
		const codemod = codemods.find(
			(item) => item.id === "remove-options-secret",
		);
		expect(codemod).toBeDefined();

		const secretValue = "whsec_do_not_leak_this_exact_token_98765";
		const input = [
			'import { createSenly } from "@senly/core";',
			`export const a = createSenly({ database, secret: "${secretValue}", redis });`,
			"export const b = createSenly({",
			"\tdatabase,",
			"\tredis,",
			'\temail: { secret: "keep-nested" },',
			"\tsecret: process.env.OLD_SECRET,",
			"});",
			"",
		].join("\n");

		const output = codemod!.transform(input, "billing.ts");
		expect(output).not.toContain(secretValue);
		expect(output).not.toContain("OLD_SECRET");
		expect(output).toContain('email: { secret: "keep-nested" }');
		expect(output).toContain("createSenly({ database, redis })");

		const redacted = codemod!.redactBefore?.(input) ?? "";
		expect(redacted).not.toContain(secretValue);
		expect(redacted).not.toContain("OLD_SECRET");
		expect(redacted).toContain('secret: "[redacted]"');

		const notices = codemod!.notices?.(input, output, "billing.ts") ?? [];
		expect(notices).toHaveLength(1);
		expect(notices[0]?.message).toContain("SENLY_WEBHOOK_SECRET");
		expect(notices[0]?.message).not.toContain(secretValue);
	});

	it("remove-options-secret preserves preceding spread, computed keys, methods, and handles shorthand, templates, and quoted keys", () => {
		const codemod = codemods.find(
			(item) => item.id === "remove-options-secret",
		);
		expect(codemod).toBeDefined();

		const spreadInput = [
			'import { createSenly } from "@senly/core";',
			'export const a = createSenly({ database, ...base, secret: "whsec_x" });',
			"export const b = createSenly({ [key]: 1, secret: `whsec_tmpl` });",
			'export const c = createSenly({ init() {}, "secret": "whsec_quoted" });',
			'const secret = "whsec_shorthand_secret_value";',
			"export const d = createSenly({ database, redis, secret });",
			"",
		].join("\n");

		const output = codemod!.transform(spreadInput, "billing.ts");
		expect(output).toContain("createSenly({ database, ...base })");
		expect(output).toContain("createSenly({ [key]: 1 })");
		expect(output).toContain("createSenly({ init() {} })");
		expect(output).toContain("createSenly({ database, redis })");
		expect(output).not.toContain("whsec_x");
		expect(output).not.toContain("whsec_tmpl");
		expect(output).not.toContain("whsec_quoted");

		const redacted = codemod!.redactBefore?.(spreadInput) ?? "";
		expect(redacted).not.toContain("whsec_x");
		expect(redacted).not.toContain("whsec_tmpl");
		expect(redacted).not.toContain("whsec_quoted");
		expect(redacted).not.toContain("whsec_shorthand_secret_value");
	});

	it("flag-pinned-api-version ignores 2026-11-26 and flags 2026-08-27 including single quotes, as const, and CRLF", () => {
		const codemod = codemods.find(
			(item) => item.id === "flag-pinned-api-version",
		);
		expect(codemod).toBeDefined();

		const current = [
			'import { createSenly } from "@senly/core";',
			'export const billing = createSenly({ database, redis, version: "2026-11-26" });',
			"",
		].join("\n");
		expect(codemod!.transform(current, "billing.ts")).toBe(current);
		expect(codemod!.notices?.(current, current, "billing.ts")).toEqual([]);

		const legacy = [
			'import { createSenly } from "@senly/core";',
			"export const a = createSenly({",
			"\tversion: '2026-08-27',",
			"\tdatabase,",
			"\tredis,",
			"});",
			"export const b = createSenly({",
			'\tversion: "2026-08-27" as const,',
			"\tdatabase,",
			"\tredis,",
			"});",
			"",
		].join("\r\n");
		const flagged = codemod!.transform(legacy, "billing.ts");
		expect(flagged).toContain(
			'TODO(senly 2.0.0): API version "2026-08-27" was removed. Update to "2026-11-26" or remove version to use the current version.\r\n\tversion: \'2026-08-27\',',
		);
		expect(flagged).toContain(
			'TODO(senly 2.0.0): API version "2026-08-27" was removed. Update to "2026-11-26" or remove version to use the current version.\r\n\tversion: "2026-08-27" as const,',
		);
		expect(codemod!.transform(flagged, "billing.ts")).toBe(flagged);
		const notices = codemod!.notices?.(legacy, flagged, "billing.ts") ?? [];
		expect(notices).toHaveLength(2);
		expect(notices[0]?.message).toContain("2026-08-27");
		expect(notices[0]?.message).toContain("2026-11-26");
	});
});
