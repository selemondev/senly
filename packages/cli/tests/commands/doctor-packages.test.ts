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
	it("splits senly-named imitations from names one edit away", () => {
		expect(
			unofficialPackages([
				"@senly/core",
				"@senly/cor",
				"@sennly/core",
				"@senly-js/core",
				"@sendly/node",
				"senly-core",
				"senly",
				"seniy",
				"sendy",
				"selly",
				"sensy",
				"sunly",
			]),
		).toEqual({
			imitations: ["@senly-js/core", "@senly/cor", "senly", "senly-core"],
			lookalikes: [
				"@sendly/node",
				"@sennly/core",
				"selly",
				"sendy",
				"seniy",
				"sensy",
				"sunly",
			],
		});
	});

	it("leaves official packages and unrelated names alone", () => {
		expect(
			unofficialPackages([
				"@senly/core",
				"@senly/billing-core",
				"@sentry/node",
				"send",
				"sendgrid",
				"sonner",
				"semver",
				"@stripe/stripe-js",
				"zod",
			]),
		).toEqual({ imitations: [], lookalikes: [] });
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
			message: "2 official Senly packages",
		});
	});

	it("tells the project to remove senly-named packages found in package.json or node_modules", async () => {
		await install("@senly/core", "@senly/cor");

		expect(
			await checkPackages(dir, {
				"@senly/core": "^1.0.0",
				"senly-core": "^1.0.0",
			}),
		).toEqual({
			id: "packages",
			status: "warn",
			message: "Not official Senly packages: @senly/cor, senly-core",
			fix: "remove @senly/cor, senly-core, then install the packages listed at https://beta.senly.dev/docs/manual-setup#install",
		});
	});

	it("asks to confirm a package one edit away without telling the project to remove it", async () => {
		await install("@senly/core", "@sendly/node");

		expect(
			await checkPackages(dir, { "@senly/core": "^1.0.0", sendy: "^6.0.0" }),
		).toEqual({
			id: "packages",
			status: "warn",
			message: "Close to a Senly package name: @sendly/node, sendy",
			fix: "check @sendly/node, sendy are the packages intended",
		});
	});

	it("lists both tiers when both are present", async () => {
		expect(
			await checkPackages(dir, { "senly-core": "^1.0.0", sunly: "^1.0.0" }),
		).toEqual({
			id: "packages",
			status: "warn",
			message:
				"Not official Senly packages: senly-core. Close to a Senly package name: sunly",
			fix: "remove senly-core, then install the packages listed at https://beta.senly.dev/docs/manual-setup#install; check sunly is the package intended",
		});
	});

	it("passes a project without node_modules or Senly packages", async () => {
		expect(await checkPackages(dir, {})).toMatchObject({
			status: "pass",
			message: "No Senly packages found",
		});
	});
});
