import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	detectPackageManager,
	detectProject,
	readProjectEnv,
	runCommand,
} from "../../src/core/project";

const dirs: string[] = [];

const fixture = async (files: Record<string, string>): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-cli-project-"));
	dirs.push(dir);
	for (const [path, content] of Object.entries(files)) {
		const full = join(dir, path);
		await mkdir(join(full, ".."), { recursive: true });
		await writeFile(full, content);
	}
	return dir;
};

const pkg = (
	deps: Record<string, string> = {},
	extra: { packageManager?: string } = {},
) => JSON.stringify({ name: "app", dependencies: deps, ...extra });

afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

describe("detectProject", () => {
	it("detects pnpm from pnpm-lock.yaml", async () => {
		const cwd = await fixture({ "package.json": pkg(), "pnpm-lock.yaml": "" });
		expect((await detectProject(cwd)).packageManager).toBe("pnpm");
	});

	it("detects bun from bun.lock", async () => {
		const cwd = await fixture({ "package.json": pkg(), "bun.lock": "" });
		expect((await detectProject(cwd)).packageManager).toBe("bun");
	});

	it("falls back to the packageManager field, then npm", async () => {
		const yarn = await fixture({
			"package.json": pkg({}, { packageManager: "yarn@4.1.0" }),
		});
		expect((await detectProject(yarn)).packageManager).toBe("yarn");
		const plain = await fixture({ "package.json": pkg() });
		expect((await detectProject(plain)).packageManager).toBe("npm");
	});

	it("detects next", async () => {
		const cwd = await fixture({
			"package.json": pkg({ next: "15.0.0", react: "19.0.0" }),
		});
		expect((await detectProject(cwd)).framework).toBe("next");
	});

	it("detects hono", async () => {
		const cwd = await fixture({ "package.json": pkg({ hono: "4.0.0" }) });
		expect((await detectProject(cwd)).framework).toBe("hono");
	});

	it("detects sveltekit from devDependencies", async () => {
		const cwd = await fixture({
			"package.json": JSON.stringify({
				devDependencies: { "@sveltejs/kit": "2.0.0" },
			}),
		});
		expect((await detectProject(cwd)).framework).toBe("sveltekit");
	});

	it("returns null without a framework dependency", async () => {
		const cwd = await fixture({ "package.json": pkg({ zod: "4.0.0" }) });
		expect((await detectProject(cwd)).framework).toBeNull();
	});

	it("prefers the full-stack framework over a server library", async () => {
		const cwd = await fixture({
			"package.json": pkg({ hono: "4.0.0", next: "15.0.0" }),
		});
		expect((await detectProject(cwd)).framework).toBe("next");
	});

	it("reads typescript, the src layout and .env files", async () => {
		const cwd = await fixture({
			"package.json": pkg(),
			"tsconfig.json": "{}",
			"src/index.ts": "",
			".env": "DATABASE_URL=postgres://a\nSENLY_SECRET='one'\n",
			".env.local": 'SENLY_SECRET="two" # local\n',
		});
		const project = await detectProject(cwd);
		expect(project).toMatchObject({
			cwd,
			typescript: true,
			srcDir: true,
			env: { DATABASE_URL: "postgres://a", SENLY_SECRET: "two" },
		});
	});

	it("reports no typescript and no src dir for a bare project", async () => {
		const cwd = await fixture({ "package.json": pkg() });
		expect(await detectProject(cwd)).toMatchObject({
			typescript: false,
			srcDir: false,
			env: {},
		});
	});
});

describe("detectPackageManager", () => {
	it("reads the lockfile, then the packageManager field", async () => {
		const pnpm = await fixture({
			"package.json": pkg({}, { packageManager: "yarn@4.1.0" }),
			"pnpm-lock.yaml": "",
		});
		expect(await detectPackageManager(pnpm)).toBe("pnpm");
		const yarn = await fixture({
			"package.json": pkg({}, { packageManager: "yarn@4.1.0" }),
		});
		expect(await detectPackageManager(yarn)).toBe("yarn");
	});

	it("returns null with no lockfile and no packageManager field", async () => {
		const plain = await fixture({ "package.json": pkg() });
		expect(await detectPackageManager(plain)).toBeNull();
		const unknown = await fixture({
			"package.json": pkg({}, { packageManager: "cnpm@9.0.0" }),
		});
		expect(await detectPackageManager(unknown)).toBeNull();
	});
});

describe("runCommand", () => {
	it("uses each package manager's one-off runner", () => {
		expect(runCommand("npm", "@senly/cli", ["migrate"])).toEqual([
			"npx",
			"@senly/cli",
			"migrate",
		]);
		expect(runCommand("pnpm", "@senly/cli", ["migrate"])).toEqual([
			"pnpm",
			"dlx",
			"@senly/cli",
			"migrate",
		]);
		expect(runCommand("yarn", "@senly/cli", [])).toEqual([
			"yarn",
			"dlx",
			"@senly/cli",
		]);
		expect(runCommand("bun", "@senly/cli", ["init"])).toEqual([
			"bunx",
			"@senly/cli",
			"init",
		]);
	});
});

describe("readProjectEnv", () => {
	it("lets each later file override the earlier ones in the documented order", async () => {
		const cwd = await fixture({
			".env": "A=env\nB=env\nC=env\nD=env\nONLY_ENV=1",
			".env.local": "B=local\nC=local\nD=local",
			".env.development": "C=development\nD=development",
			".env.development.local": "D=development-local\nONLY_DEV_LOCAL=1",
		});
		expect((await readProjectEnv(cwd)).values).toEqual({
			A: "env",
			B: "local",
			C: "development",
			D: "development-local",
			ONLY_ENV: "1",
			ONLY_DEV_LOCAL: "1",
		});
	});

	it("skips missing files and ignores files outside the four names", async () => {
		const cwd = await fixture({
			".env.development.local": "KEY=dev-local",
			".env.production": "KEY=production",
		});
		expect((await readProjectEnv(cwd)).values).toEqual({ KEY: "dev-local" });
	});

	it("keeps ciphertext out of the values and names it instead", async () => {
		const cwd = await fixture({
			".env": "PLAIN=1\nSEALED_PROJECT_ENV_NAME=encrypted:BDb7t",
		});
		expect(await readProjectEnv(cwd)).toEqual({
			values: { PLAIN: "1" },
			encrypted: ["SEALED_PROJECT_ENV_NAME"],
			files: [".env"],
			decryption: "none",
		});
	});
});
