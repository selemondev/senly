import { spawn } from "node:child_process";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { runSignal } from "../../core/abort";
import { CliError } from "../../core/errors";
import { run, type RunResult } from "../../core/exec";
import type { Output } from "../../core/output";
import {
	exists,
	type FrameworkId,
	type PackageManager,
} from "../../core/project";
import { plain } from "../../core/redact";
import { cli, quote } from "../../core/runner";
import { type ScaffoldFramework, scaffoldPlan } from "./scaffold-commands";

export const needsScaffold = async (cwd: string): Promise<boolean> =>
	!(await exists(join(cwd, "package.json"), "file"));

export const isValidAppName = (name: string): boolean =>
	name.length <= 214 &&
	/^[a-z0-9~-][a-z0-9._~-]*$/.test(name) &&
	name !== "node_modules" &&
	name !== "favicon.ico";

const isEmptyOrMissing = async (dir: string): Promise<boolean> => {
	try {
		if (!(await stat(dir)).isDirectory()) return false;
	} catch {
		return true;
	}
	return (await readdir(dir)).length === 0;
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue | undefined };

const json = (value: JsonValue): string =>
	`${JSON.stringify(value, null, 2)}\n`;

const NODE_TSCONFIG = {
	compilerOptions: {
		target: "ES2022",
		module: "ESNext",
		moduleResolution: "Bundler",
		strict: true,
		skipLibCheck: true,
		noEmit: true,
		types: ["node"],
	},
	include: ["src"],
};

const BUN_TSCONFIG = {
	compilerOptions: {
		target: "ESNext",
		module: "Preserve",
		moduleResolution: "Bundler",
		allowImportingTsExtensions: true,
		verbatimModuleSyntax: true,
		strict: true,
		skipLibCheck: true,
		noEmit: true,
	},
	include: ["src"],
};

const EXPRESS_ENTRY = `import express from "express";

const app = express();

app.use(express.json());

app.get("/", (_request, response) => {
  response.send("Hello from express");
});

app.listen(3000, () => {
  console.log("Listening on http://localhost:3000");
});
`;

const ELYSIA_NODE_ENTRY = `import { node } from "@elysiajs/node";
import { Elysia } from "elysia";

new Elysia({ adapter: node() })
  .use(new Elysia().get("/", () => "Hello from Elysia"))
  .listen(3000);
`;

const NODE_DEV_DEPENDENCIES = {
	"@types/node": "^24.0.0",
	tsx: "^4.20.0",
	typescript: "^5.9.0",
};

const TSX_DEV = "tsx watch --env-file=.env src/index.ts";

type MinimalManifest = {
	scripts: { dev: string };
	dependencies?: Record<string, string>;
	devDependencies: Record<string, string>;
};

interface MinimalApp {
	manifest: MinimalManifest;
	entry: string | null;
}

const minimalApp = (framework: FrameworkId): MinimalApp => {
	switch (framework) {
		case "bun":
			return {
				manifest: {
					scripts: { dev: "bun --watch src/index.ts" },
					devDependencies: { "@types/bun": "^1.2.0", typescript: "^5.9.0" },
				},
				entry: null,
			};
		case "express":
			return {
				manifest: {
					scripts: { dev: TSX_DEV },
					dependencies: { express: "^5.1.0" },
					devDependencies: {
						"@types/express": "^5.0.0",
						...NODE_DEV_DEPENDENCIES,
					},
				},
				entry: EXPRESS_ENTRY,
			};
		case "elysia":
			return {
				manifest: {
					scripts: { dev: TSX_DEV },
					dependencies: { "@elysiajs/node": "^1.2.0", elysia: "^1.2.0" },
					devDependencies: NODE_DEV_DEPENDENCIES,
				},
				entry: ELYSIA_NODE_ENTRY,
			};
		default:
			return {
				manifest: {
					scripts: { dev: TSX_DEV },
					devDependencies: NODE_DEV_DEPENDENCIES,
				},
				entry: null,
			};
	}
};

const writeMinimal = async (
	dir: string,
	name: string,
	framework: FrameworkId,
): Promise<void> => {
	await mkdir(dir, { recursive: true });
	const { manifest, entry } = minimalApp(framework);
	await mkdir(join(dir, "src"), { recursive: true });
	await writeFile(
		join(dir, "package.json"),
		json({
			name,
			version: "0.0.0",
			private: true,
			type: "module",
			...manifest,
		}),
	);
	await writeFile(
		join(dir, "tsconfig.json"),
		json(framework === "bun" ? BUN_TSCONFIG : NODE_TSCONFIG),
	);
	if (entry !== null) await writeFile(join(dir, "src/index.ts"), entry);
};

export type ScaffoldRun = (
	cmd: string,
	args: string[],
	opts: { cwd: string; interactive: boolean },
) => Promise<RunResult>;

const STDERR_FD = 2;

export const runScaffolder: ScaffoldRun = (cmd, args, opts) => {
	if (!opts.interactive) return run(cmd, args, { cwd: opts.cwd });
	return new Promise((resolvePromise, reject) => {
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
			stdio: ["inherit", STDERR_FD, STDERR_FD],
			shell: process.platform === "win32",
			signal: runSignal(),
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			reject(
				error.code === "ENOENT"
					? new CliError({
							reason: "command_not_found",
							message: `Couldn't find ${cmd} on the PATH.`,
							fix: { text: `Install ${cmd}, then run the command again.` },
							data: { command: cmd },
						})
					: error,
			);
		});
		child.on("close", (code) =>
			resolvePromise({ code: code ?? 1, stdout: "", stderr: "" }),
		);
	});
};

export const scaffoldApp = async (
	input: {
		cwd: string;
		name: string;
		framework: ScaffoldFramework;
		packageManager: PackageManager;
		output: Output;
		skipInstall?: boolean;
		fixes?: { retry: (name: string) => string; inside: string };
	},
	deps: { run?: ScaffoldRun } = {},
): Promise<string> => {
	const { cwd, name, framework, packageManager, output, skipInstall } = input;
	const fixes = input.fixes ?? {
		retry: (other: string) => cli("init", "--name", other),
		inside: cli("init"),
	};
	const dir = resolve(cwd, name);
	if (!(await isEmptyOrMissing(dir))) {
		throw new CliError({
			reason: "file_exists",
			message: `Can't create ${name}. The folder isn't empty.`,
			rows: [["Folder", dir]],
			fix: {
				text: "Pick another name, then run:",
				command: fixes.retry(`${name}-app`),
			},
			data: { path: dir },
		});
	}

	const plan = scaffoldPlan(
		framework,
		packageManager,
		name,
		skipInstall ?? false,
	);
	if (plan.kind === "minimal") {
		await writeMinimal(dir, name, framework);
		return dir;
	}

	const [bin, ...args] = plan.argv;
	if (bin === undefined) throw new Error(`No create command for ${framework}`);
	const command = plan.argv.map((arg) => quote(arg)).join(" ");
	output.progress(`Creating ${name} with ${command}…`);
	const result = await (deps.run ?? runScaffolder)(bin, args, {
		cwd,
		interactive: output.mode.interactive,
	});
	if (result.code !== 0) {
		const detail = plain(result.stderr.trim().split("\n").slice(-3).join("\n"));
		const rows: [string, string][] = [["Command", command]];
		if (detail !== "") rows.push(["Detail", detail]);
		rows.push(["Docs", plan.docs]);
		throw new CliError({
			reason: "scaffold_failed",
			message: `Failed to create ${name}. ${bin} exited with code ${result.code}.`,
			rows,
			fix: {
				text: `Run the command above yourself, then run this inside ${name}:`,
				command: fixes.inside,
			},
			data: { command, exitCode: result.code },
		});
	}

	if (await exists(join(dir, "package.json"), "file")) return dir;
	throw new CliError({
		reason: "scaffold_missing",
		message: `Couldn't find the new app in ${dir}.`,
		rows: [
			["Command", command],
			["Cause", "The command finished, but the folder has no package.json."],
		],
		fix: {
			text: "Go into the folder the command created, then run:",
			command: fixes.inside,
		},
		data: { path: dir },
	});
};
