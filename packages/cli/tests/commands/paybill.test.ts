import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";

useNpxRunner();

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-paybill-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const billing = async (options: string): Promise<void> => {
	const path = join(dir, "src/billing.ts");
	await mkdir(dirname(path), { recursive: true });
	await writeFile(
		path,
		`export const billing = { $schema: {}, options: ${options} };\n`,
	);
};

const run = (...args: string[]): Promise<CliRun> =>
	runMain(["paybill", "register-urls", "--cwd", dir, "--json", ...args], {
		env: { SENLY_URL: undefined, DARAJA_BUSINESS_SHORT_CODE: "600000" },
	});

describe("paybill register-urls", () => {
	it("refuses a response type other than completed or cancelled", async () => {
		await billing(`{ baseURL: "https://shop.example.co.ke" }`);

		const result = await run("--response-type", "ignore");

		expect(result.code).not.toBe(0);
		expect(result.stdout + result.stderr).toContain("Unknown response type");
	});

	it("refuses an app address that M-PESA cannot reach, before calling M-PESA", async () => {
		await billing(`{ baseURL: "http://localhost:3000" }`);

		const result = await run();

		expect(result.code).not.toBe(0);
		expect(result.stdout + result.stderr).toContain("paybill_url_invalid");
	});
});
