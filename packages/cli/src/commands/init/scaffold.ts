import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { CliError, EXIT } from "../../core/errors";
import { run } from "../../core/exec";
import type { Output } from "../../core/output";
import {
	exists,
	type FrameworkId,
	type PackageManager,
} from "../../core/project";
import { cli, quote } from "../../core/runner";
import { type ScaffoldFramework, scaffoldPlan } from "./scaffold-commands";

const MANIFESTS = ["package.json", "deno.json", "deno.jsonc"];

/** True when `cwd` holds no package.json (or deno.json), so init has no app to add billing to. */
export const needsScaffold = async (cwd: string): Promise<boolean> => {
	for (const file of MANIFESTS) {
		if (await exists(join(cwd, file), "file")) return false;
	}
	return true;
};

/** An unscoped npm package name that also works as a folder name: lowercase, URL-safe, no leading dot or underscore. */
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

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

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

// Elysia needs the Node adapter off Bun. init mounts billing on the first `new Elysia()`, the inner app here.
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

/** package.json fields beyond the basics, and a server file when init can patch one rather than write its own. */
const minimalApp = (
	framework: FrameworkId,
): { manifest: Record<string, unknown>; entry: string | null } => {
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

/**
 * Writes the smallest app init can build on. Node and Bun get an empty src/ rather than a server file: init's own
 * src/index.ts for them is already a complete server, and it can't merge billing into one that exists. Express and
 * Elysia get a server init can patch. Deno gets only deno.json, so init writes main.ts, the entry `deno init` uses.
 */
const writeMinimal = async (
	dir: string,
	name: string,
	framework: FrameworkId,
): Promise<void> => {
	await mkdir(dir, { recursive: true });
	if (framework === "deno") {
		await writeFile(
			join(dir, "deno.json"),
			json({
				tasks: { dev: "deno run --watch --env-file=.env -A main.ts" },
			}),
		);
		return;
	}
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

/**
 * Creates `<cwd>/<name>` with the framework's official create command, or a minimal app for plain runtimes, and returns
 * its absolute path. Refuses a target folder that already has files in it.
 */
export const scaffoldApp = async (
	input: {
		cwd: string;
		name: string;
		framework: ScaffoldFramework;
		packageManager: PackageManager;
		output: Output;
		/** Asks the create command not to install dependencies, for when init installs them afterwards. */
		skipInstall?: boolean;
		/**
		 * Fix lines that repeat the user's own init command: `retry` with a different `--name`, and `inside` to run in the
		 * created folder. Defaults to a bare `senly init`.
		 */
		fixes?: { retry: (name: string) => string; inside: string };
	},
	deps: { run?: typeof run } = {},
): Promise<string> => {
	const { cwd, name, framework, packageManager, output, skipInstall } = input;
	const fixes = input.fixes ?? {
		retry: (other: string) => cli("init", "--name", other),
		inside: cli("init"),
	};
	const dir = resolve(cwd, name);
	if (!(await isEmptyOrMissing(dir))) {
		throw new CliError({
			code: "SCAFFOLD_TARGET_EXISTS",
			message: `${name} already exists`,
			why: `The folder ${dir} isn't empty, and a new app needs an empty one.`,
			fix: fixes.retry(`${name}-app`),
			exit: EXIT.usage,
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
	output.info(`Running ${command}`);
	// In json mode stdout carries one JSON document, so the scaffolder's output is captured instead of streamed.
	const result = await (deps.run ?? run)(bin, args, {
		cwd,
		inherit: !output.json,
	});
	if (result.code !== 0) {
		const detail = result.stderr.trim().split("\n").slice(-3).join("\n");
		throw new CliError({
			code: "SCAFFOLD_FAILED",
			message: `Couldn't create ${name}`,
			why: `${command} exited with code ${result.code}.${detail ? `\n${detail}` : ""} See ${plan.docs}`,
			fix: `Run ${command} yourself, then run ${fixes.inside} inside ${name}`,
		});
	}

	const manifests = framework === "deno" ? MANIFESTS : ["package.json"];
	for (const file of manifests) {
		if (await exists(join(dir, file), "file")) return dir;
	}
	throw new CliError({
		code: "SCAFFOLD_MISSING",
		message: `Couldn't find ${name}`,
		why: `${command} finished, but ${dir} has no ${manifests.join(" or ")}. The create command may have put the app in another folder.`,
		fix: `Go into the folder it created, then run ${fixes.inside}`,
	});
};
