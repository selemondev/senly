import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	isValidAppName,
	needsScaffold,
	scaffoldApp,
	type ScaffoldRun,
} from "../../src/commands/init/scaffold";
import type { ScaffoldFramework } from "../../src/commands/init/scaffold-commands";
import { TEMPLATES } from "../../src/commands/init/templates";
import type { TemplateContext } from "../../src/commands/init/templates/types";
import { CliError } from "../../src/core/errors";
import { detectMode } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";

const templateContext: TemplateContext = {
	srcDir: true,
	basePath: "/api/billing",
	ts: true,
	appName: "Acme",
	tunnel: false,
	dependencies: {},
	database: "postgres",
	redis: "ioredis",
};

let dir: string;
let infos: string[];

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-scaffold-"));
	infos = [];
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const output = () => ({
	...createOutput(
		detectMode({
			json: false,
			nonInteractive: true,
			color: false,
			debug: false,
			env: {},
			stdin: {},
			stdout: {},
			stderr: {},
		}),
	),
	progress: (text: string) => {
		infos.push(text);
	},
});

const scaffold = (
	framework: ScaffoldFramework,
	name = "my-app",
	runner?: ScaffoldRun,
) =>
	scaffoldApp(
		{ cwd: dir, name, framework, packageManager: "npm", output: output() },
		{ run: runner },
	);

const readJson = async (path: string) =>
	JSON.parse(await readFile(path, "utf8"));

const failure = async (promise: Promise<unknown>): Promise<CliError> => {
	const error = await promise.catch((caught: unknown) => caught);
	expect(error).toBeInstanceOf(CliError);
	// SAFETY: asserted just above.
	return error as CliError;
};

describe("needsScaffold", () => {
	it("is true for a folder without package.json", async () => {
		expect(await needsScaffold(dir)).toBe(true);
	});

	it("is false once package.json exists", async () => {
		await writeFile(join(dir, "package.json"), "{}");
		expect(await needsScaffold(dir)).toBe(false);
	});
});

describe("isValidAppName", () => {
	it.each([
		"my-app",
		"app",
		"app2",
		"my.app",
		"my_app",
		"~app",
		"a".repeat(214),
	])("accepts %s", (name) => {
		expect(isValidAppName(name)).toBe(true);
	});

	it.each([
		"",
		"My-App",
		"my app",
		".app",
		"_app",
		"@scope/app",
		"app/sub",
		"app!",
		"node_modules",
		"favicon.ico",
		"a".repeat(215),
	])("rejects %j", (name) => {
		expect(isValidAppName(name)).toBe(false);
	});
});

describe("scaffoldApp minimal", () => {
	it("writes a tsx node app with an empty src for init's server file", async () => {
		const app = await scaffold("node");
		expect(app).toBe(join(dir, "my-app"));
		const pkg = await readJson(join(app, "package.json"));
		expect(pkg).toMatchObject({
			name: "my-app",
			type: "module",
			private: true,
			scripts: { dev: "tsx watch --env-file=.env src/index.ts" },
		});
		expect(pkg.devDependencies).toHaveProperty("tsx");
		expect(pkg.devDependencies).toHaveProperty("typescript");
		expect(pkg.dependencies).toBeUndefined();
		expect(await readJson(join(app, "tsconfig.json"))).toHaveProperty(
			"compilerOptions",
		);
		expect(await readdir(join(app, "src"))).toEqual([]);
	});

	it("writes a bun app that runs with bun --watch", async () => {
		const app = await scaffold("bun");
		const pkg = await readJson(join(app, "package.json"));
		expect(pkg).toMatchObject({
			name: "my-app",
			type: "module",
			private: true,
			scripts: { dev: "bun --watch src/index.ts" },
		});
		expect(pkg.devDependencies).toHaveProperty("@types/bun");
		expect(pkg.devDependencies).not.toHaveProperty("tsx");
		expect(await readJson(join(app, "tsconfig.json"))).toHaveProperty(
			"compilerOptions",
		);
		expect(await readdir(join(app, "src"))).toEqual([]);
	});

	it("writes an express app with a server init can patch", async () => {
		const app = await scaffold("express");
		const pkg = await readJson(join(app, "package.json"));
		expect(pkg).toMatchObject({
			name: "my-app",
			type: "module",
			private: true,
			scripts: { dev: "tsx watch --env-file=.env src/index.ts" },
		});
		expect(pkg.dependencies).toHaveProperty("express");
		expect(pkg.devDependencies).toHaveProperty("@types/express");
		const entry = await readFile(join(app, "src/index.ts"), "utf8");
		expect(entry).toContain('import express from "express";');
		expect(entry).toMatch(/^const app = express\(\);$/m);
		expect(entry).toContain("app.listen(3000");
		expect(await readJson(join(app, "tsconfig.json"))).toHaveProperty(
			"compilerOptions",
		);
	});

	it("writes an elysia app on the Node adapter when the package manager isn't bun", async () => {
		const app = await scaffold("elysia");
		const pkg = await readJson(join(app, "package.json"));
		expect(pkg.scripts).toEqual({
			dev: "tsx watch --env-file=.env src/index.ts",
		});
		expect(pkg.dependencies).toHaveProperty("elysia");
		expect(pkg.dependencies).toHaveProperty("@elysiajs/node");
		const entry = await readFile(join(app, "src/index.ts"), "utf8");
		expect(entry).toContain("adapter: node()");
		expect(entry).toContain(".listen(3000)");
	});

	it.each<ScaffoldFramework>(["express", "elysia"])(
		"writes a %s server that init's template can patch",
		async (framework) => {
			const app = await scaffold(framework);
			const entry = await readFile(join(app, "src/index.ts"), "utf8");
			const mount = TEMPLATES[framework](templateContext).files.find(
				(file) => file.role === "mount",
			);
			expect(mount?.path).toBe("src/index.ts");
			expect(mount?.patch?.(entry)).toContain("billing.handler");
		},
	);

	it("scaffolds into an existing empty folder", async () => {
		await mkdir(join(dir, "my-app"));
		const app = await scaffold("node");
		expect(await readdir(app)).toEqual(
			expect.arrayContaining(["package.json", "tsconfig.json", "src"]),
		);
	});
});

describe("scaffoldApp refusals", () => {
	it("refuses a folder that already has files", async () => {
		await mkdir(join(dir, "my-app"));
		await writeFile(join(dir, "my-app", "keep.txt"), "mine");
		const error = await failure(scaffold("node"));
		expect(error.reason).toBe("file_exists");
		expect(error.exit).toBe(1);
		expect(error.message).toBe("Can't create my-app. The folder isn't empty.");
		expect(error.fix?.command).toContain("--name");
		expect(await readdir(join(dir, "my-app"))).toEqual(["keep.txt"]);
	});

	it("uses the caller's fix commands", async () => {
		await mkdir(join(dir, "my-app"));
		await writeFile(join(dir, "my-app", "keep.txt"), "mine");
		const fixes = {
			retry: (name: string) => `senly init --yes --name ${name}`,
			inside: "senly init --yes",
		};
		const error = await failure(
			scaffoldApp({
				cwd: dir,
				name: "my-app",
				framework: "node",
				packageManager: "npm",
				output: output(),
				fixes,
			}),
		);
		expect(error.fix?.command).toBe("senly init --yes --name my-app-app");

		const failed = await failure(
			scaffoldApp(
				{
					cwd: dir,
					name: "fresh",
					framework: "next",
					packageManager: "npm",
					output: output(),
					fixes,
				},
				{ run: async () => ({ code: 1, stdout: "", stderr: "" }) },
			),
		);
		expect(failed.fix?.command).toBe("senly init --yes");
		expect(failed.fix?.text).toMatch(/inside fresh:$/);
	});

	it("refuses a file in the way", async () => {
		await writeFile(join(dir, "my-app"), "file");
		const error = await failure(scaffold("node"));
		expect(error.reason).toBe("file_exists");
	});
});

describe("scaffoldApp create", () => {
	it("runs the create command in cwd and returns the new folder", async () => {
		const calls: {
			cmd: string;
			args: string[];
			cwd: string;
			interactive: boolean;
		}[] = [];
		const runner: ScaffoldRun = async (cmd, args, opts) => {
			calls.push({ cmd, args, ...opts });
			await mkdir(join(opts.cwd, "my-app"));
			await writeFile(join(opts.cwd, "my-app", "package.json"), "{}");
			return { code: 0, stdout: "", stderr: "" };
		};
		const app = await scaffold("next", "my-app", runner);
		expect(app).toBe(join(dir, "my-app"));
		expect(calls).toHaveLength(1);
		expect(calls[0]?.cwd).toBe(dir);
		expect(calls[0]?.interactive).toBe(false);
		expect([calls[0]?.cmd, ...(calls[0]?.args ?? [])]).toContain("my-app");
		expect(infos).toHaveLength(1);
		expect(infos[0]).toContain(calls[0]?.cmd);
		expect(infos[0]).toContain("my-app");
	});

	it("fails with the command to run by hand when it exits non-zero", async () => {
		const runner: ScaffoldRun = async () => ({
			code: 1,
			stdout: "",
			stderr: "boom",
		});
		const error = await failure(scaffold("next", "my-app", runner));
		expect(error.reason).toBe("scaffold_failed");
		expect(error.exit).toBe(1);
		expect(error.message).toBe(
			"Failed to create my-app. npx exited with code 1.",
		);
		expect(error.rows).toContainEqual(["Detail", "boom"]);
		const command = error.rows.find(([label]) => label === "Command")?.[1];
		expect(command).toContain("create-next-app");
		expect(infos[0]).toContain(command);
		expect(error.fix?.command).toContain("init");
	});

	it("keeps app text out of the error rows", async () => {
		const runner: ScaffoldRun = async () => ({
			code: 1,
			stdout: "",
			stderr: "\u001B[31mfailed\u001B[0m DATABASE_URL=postgres://u:secret@h/db",
		});
		const error = await failure(scaffold("next", "my-app", runner));
		const detail = error.rows.find(([label]) => label === "Detail")?.[1] ?? "";
		expect(detail).not.toContain("secret");
		expect(detail).not.toContain("\u001B");
	});

	it("fails when the command leaves no package.json in the folder", async () => {
		const runner: ScaffoldRun = async () => ({
			code: 0,
			stdout: "",
			stderr: "",
		});
		const error = await failure(scaffold("next", "my-app", runner));
		expect(error.reason).toBe("scaffold_missing");
		expect(error.fix?.command).toContain("init");
	});

	it("keeps the create command's output off stdout when there is no terminal", async () => {
		const calls: boolean[] = [];
		const runner: ScaffoldRun = async (_cmd, _args, opts) => {
			calls.push(opts.interactive);
			return { code: 1, stdout: "child stdout", stderr: "" };
		};
		await failure(scaffold("next", "my-app", runner));
		expect(calls).toEqual([false]);
	});
});
