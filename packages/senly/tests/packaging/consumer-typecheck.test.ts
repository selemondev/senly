import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

const run = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, "../../../..");
const tsc = join(repoRoot, "node_modules/.bin/tsc");

let consumer = "";

beforeAll(async () => {
	consumer = await mkdtemp(join(tmpdir(), "senly-consumer-"));
	const modules = join(consumer, "node_modules");
	await mkdir(join(modules, "@senly"), { recursive: true });
	await symlink(
		join(repoRoot, "packages/senly"),
		join(modules, "@senly/core"),
		"junction",
	);
	await symlink(
		join(repoRoot, "node_modules/@types"),
		join(modules, "@types"),
		"junction",
	);
	await writeFile(
		join(consumer, "package.json"),
		JSON.stringify({ name: "consumer", private: true, type: "module" }),
	);
});

afterAll(async () => {
	if (consumer) await rm(consumer, { recursive: true, force: true });
});

const typecheck = async (input: {
	file: string;
	source: string;
	moduleResolution: "nodenext" | "bundler";
	skipLibCheck: boolean;
}): Promise<string[]> => {
	await writeFile(join(consumer, input.file), input.source);
	const args = [
		"--noEmit",
		"--strict",
		"--target",
		"es2022",
		"--module",
		input.moduleResolution === "nodenext" ? "nodenext" : "esnext",
		"--moduleResolution",
		input.moduleResolution,
		"--skipLibCheck",
		String(input.skipLibCheck),
		"--types",
		"node",
		input.file,
	];
	const output = await run(tsc, args, { cwd: consumer }).then(
		({ stdout }) => stdout,
		(error: { stdout?: string }) => error.stdout ?? "",
	);
	return output.split("\n").filter((line) => line.includes("error TS"));
};

describe("@senly/core as installed by a TypeScript consumer", () => {
	test("a NodeNext consumer sees createSenly as a typed function, not any", async () => {
		const errors = await typecheck({
			file: "nodenext-probe.ts",
			source: [
				'import { createSenly } from "@senly/core";',
				'export const control: number = "control";',
				"export const probe: number = createSenly;",
				"",
			].join("\n"),
			moduleResolution: "nodenext",
			skipLibCheck: true,
		});
		expect(errors.join("\n")).toContain(
			"Type 'string' is not assignable to type 'number'",
		);
		expect(errors.join("\n")).toContain(
			"=> Payment<Options>' is not assignable to type 'number'",
		);
	}, 60_000);

	test("a consumer typechecking with skipLibCheck off gets no errors from @senly/core's published declarations", async () => {
		const errors = await typecheck({
			file: "strict-probe.ts",
			source: [
				'import { createSenly, type SenlyOptions } from "@senly/core";',
				"export const handlerFor = (options: SenlyOptions) =>",
				"\tcreateSenly(options).handler;",
				"",
			].join("\n"),
			moduleResolution: "bundler",
			skipLibCheck: false,
		});

		expect(errors.filter((line) => line.includes("strict-probe.ts"))).toEqual(
			[],
		);
		const fromCoreDist = [
			...new Set(
				errors
					.filter((line) => line.includes("packages/senly/dist/"))
					.map((line) => line.replace(/^.*error /, "")),
			),
		];
		expect(fromCoreDist).toEqual([]);
	}, 60_000);
});
