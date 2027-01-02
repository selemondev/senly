import { execFile } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { packWorkspaces } from "../../../tools/release/pack-workspaces.ts";

const execFileAsync = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, "../../..");
const cli = join(repoRoot, "packages/cli/dist/cli.js");
const REMIX_VERSION = "2.16.8";

const env: NodeJS.ProcessEnv = {
	...Object.fromEntries(
		Object.entries(process.env).filter(
			([key]) => !["SENLY_SECRET", "DATABASE_URL", "NODE_ENV"].includes(key),
		),
	),
	DO_NOT_TRACK: "1",
	ASTRO_TELEMETRY_DISABLED: "1",
	NEXT_TELEMETRY_DISABLED: "1",
	NUXT_TELEMETRY_DISABLED: "1",
};

const run = async (
	command: string,
	args: string[],
	cwd: string,
): Promise<string> => {
	const pending = execFileAsync(command, args, {
		cwd,
		env,
		timeout: 480_000,
		maxBuffer: 64 * 1024 * 1024,
	});
	pending.child.stdin?.end();
	try {
		return (await pending).stdout;
	} catch (error) {
		// SAFETY: execFile rejects with an ExecException that carries the child's stdout and stderr strings.
		const { stdout = "", stderr = "" } = error as {
			stdout?: string;
			stderr?: string;
		};
		const tail = `${stdout}\n${stderr}`
			.trim()
			.split("\n")
			.slice(-40)
			.join("\n");
		throw new Error(`${command} ${args.join(" ")} failed in ${cwd}\n${tail}`, {
			cause: error,
		});
	}
};

let work = "";
const tarballs = new Map<string, string>();

beforeAll(async () => {
	work = await mkdtemp(join(tmpdir(), "senly-template-builds-"));
	const packed = join(work, "tarballs");
	await mkdir(packed);
	packWorkspaces(packed);
	for (const file of await readdir(packed)) {
		const tarball = join(packed, file);
		const { name }: { name: string } = JSON.parse(
			await run("tar", ["-xOzf", tarball, "package/package.json"], packed),
		);
		tarballs.set(name, tarball);
	}
}, 300_000);

afterAll(async () => {
	if (work) await rm(work, { recursive: true, force: true });
});

const init = async (cwd: string, args: string[]): Promise<string> => {
	const report: {
		install: { command: string } | null;
		scaffolded: { dir: string } | null;
	} = JSON.parse(
		await run(
			"node",
			[
				cli,
				"init",
				...args,
				"--package-manager",
				"npm",
				"--yes",
				"--no-install",
				"--no-migrate",
				"--json",
			],
			cwd,
		),
	);
	if (report.install === null) throw new Error("init planned no install");
	const app = report.scaffolded?.dir ?? cwd;
	const local = (name: string): string | undefined => {
		const tarball = tarballs.get(name);
		return tarball === undefined ? undefined : `file:${relative(app, tarball)}`;
	};
	const manifestPath = join(app, "package.json");
	const manifest: {
		dependencies?: Record<string, string>;
		devDependencies?: Record<string, string>;
		overrides?: Record<string, string | Record<string, string> | undefined>;
	} = JSON.parse(await readFile(manifestPath, "utf8"));
	for (const deps of [manifest.dependencies, manifest.devDependencies]) {
		if (!deps) continue;
		for (const name of Object.keys(deps)) {
			const archive = local(name);
			if (archive) deps[name] = archive;
		}
	}
	manifest.overrides = {
		...manifest.overrides,
		...Object.fromEntries(
			[...tarballs.keys()].map((name) => [name, local(name)]),
		),
	};
	await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	await run("npm", ["install", "--no-audit", "--no-fund"], app);
	for (const line of report.install.command.split(" && ")) {
		const [bin = "npm", ...rest] = line.split(" ");
		expect(bin).toBe("npm");
		if (rest.length === 1 && rest[0] === "install") continue;
		await run(
			bin,
			[...rest.map((arg) => local(arg) ?? arg), "--no-audit", "--no-fund"],
			app,
		);
	}
	return app;
};

describe("apps written by senly init", () => {
	it.each([
		"next",
		"nuxt",
		"sveltekit",
		"astro",
		"react-router",
		"solid-start",
		"tanstack-start",
		"waku",
		"express",
		"hono",
		"elysia",
		"nitro",
		"node",
		"bun",
	])(
		"%s builds for production",
		async (framework) => {
			const app = await init(work, [
				"--framework",
				framework,
				"--name",
				`${framework}-app`,
			]);
			await run("npm", ["run", "build"], app);
			await rm(app, { recursive: true, force: true });
		},
		900_000,
	);

	it("remix v2 builds for production", async () => {
		await run(
			"npx",
			[
				"--yes",
				`create-remix@${REMIX_VERSION}`,
				"remix-app",
				"--template",
				`https://github.com/remix-run/remix/tree/remix@${REMIX_VERSION}/templates/remix`,
				"--no-install",
				"--no-git-init",
				"--yes",
			],
			work,
		);
		const app = await init(join(work, "remix-app"), ["--framework", "remix"]);
		await run("npm", ["run", "build"], app);
		await rm(app, { recursive: true, force: true });
	}, 900_000);
});
