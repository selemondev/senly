import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkPackages } from "../../src/commands/doctor";
import { unofficialPackages } from "../../src/core/official-packages";

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-doctor-packages-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const install = async (...names: string[]): Promise<void> => {
	for (const name of names) {
		await mkdir(join(dir, "node_modules", name), { recursive: true });
	}
};

describe("unofficialPackages", () => {
	it("names lookalike scopes, unknown @senly names and senly-prefixed packages", () => {
		expect(
			unofficialPackages([
				"@senly/core",
				"@senly/cor",
				"@sennly/core",
				"@senyl/react",
				"@senly-js/core",
				"senly-core",
				"senly",
				"seniy",
			]),
		).toEqual([
			"@senly-js/core",
			"@senly/cor",
			"@sennly/core",
			"@senyl/react",
			"seniy",
			"senly",
			"senly-core",
		]);
	});

	it("leaves official packages and unrelated names alone", () => {
		expect(
			unofficialPackages([
				"@senly/core",
				"@senly/billing-core",
				"@sentry/node",
				"send",
				"sendgrid",
				"semver",
				"@stripe/stripe-js",
				"zod",
			]),
		).toEqual([]);
	});
});

describe("checkPackages", () => {
	it("passes and counts the official packages a project uses", async () => {
		await install("@senly/core", "@senly/redis", "zod");

		expect(
			await checkPackages(dir, { "@senly/core": "^1.0.0", zod: "^4.0.0" }),
		).toEqual({
			id: "packages",
			status: "pass",
			message: "2 official @senly packages",
		});
	});

	it("warns about lookalikes found in package.json or node_modules", async () => {
		await install("@senly/core", "@sennly/core");

		expect(
			await checkPackages(dir, {
				"@senly/core": "^1.0.0",
				"senly-core": "^1.0.0",
			}),
		).toEqual({
			id: "packages",
			status: "warn",
			message: "Not official Senly packages: @sennly/core, senly-core",
			fix: "remove them, then install the packages listed at https://senly.dev/docs/manual-setup#install",
		});
	});

	it("passes a project without node_modules or Senly packages", async () => {
		expect(await checkPackages(dir, {})).toMatchObject({
			status: "pass",
			message: "No @senly packages found",
		});
	});
});
