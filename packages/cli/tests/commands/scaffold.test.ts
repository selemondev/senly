import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { planInit } from "../../src/commands/init/plan";
import {
	alternateAppName,
	isCurrentDirInput,
	isFolderAvailable,
	isValidAppName,
	needsScaffold,
	packageNameFromDir,
	scaffoldApp,
} from "../../src/commands/init/scaffold";
import {
	SCAFFOLD_FRAMEWORKS,
	type ScaffoldFramework,
} from "../../src/commands/init/starters";
import { TEMPLATES } from "../../src/commands/init/templates";
import type { TemplateContext } from "../../src/commands/init/templates/types";
import { CliError } from "../../src/core/errors";
import { detectProject, type PackageManager } from "../../src/core/project";

const ALL_FRAMEWORKS = [...SCAFFOLD_FRAMEWORKS];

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

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-scaffold-"));
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const scaffold = (
	framework: ScaffoldFramework,
	name = "my-app",
	packageManager: PackageManager = "npm",
) =>
	scaffoldApp({
		cwd: dir,
		name,
		framework,
		packageManager,
	});

const readJson = async (path: string) =>
	JSON.parse(await readFile(path, "utf8"));

const failure = async (promise: Promise<unknown>): Promise<CliError> => {
	try {
		await promise;
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected a CliError");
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

	it("keeps alternateAppName within npm's 214-character limit", () => {
		const maxName = "a".repeat(214);
		const alt = alternateAppName(maxName);
		expect(alt.length).toBeLessThanOrEqual(214);
		expect(isValidAppName(alt)).toBe(true);
		expect(alternateAppName("my-app")).toBe("my-app-app");
	});
});

describe("isFolderAvailable", () => {
	it("returns true for a missing, empty, or git-only directory and false otherwise", async () => {
		expect(await isFolderAvailable(join(dir, "missing"))).toBe(true);
		await mkdir(join(dir, "empty"));
		expect(await isFolderAvailable(join(dir, "empty"))).toBe(true);
		await mkdir(join(dir, "git-only", ".git"), { recursive: true });
		expect(await isFolderAvailable(join(dir, "git-only"))).toBe(true);
		await mkdir(join(dir, "full"));
		await writeFile(join(dir, "full", "a.txt"), "x");
		expect(await isFolderAvailable(join(dir, "full"))).toBe(false);
		await writeFile(join(dir, "file"), "x");
		expect(await isFolderAvailable(join(dir, "file"))).toBe(false);
	});

	it("derives valid npm package names from directory paths and detects current-dir inputs", () => {
		expect(isCurrentDirInput(".")).toBe(true);
		expect(isCurrentDirInput("./")).toBe(true);
		expect(isCurrentDirInput("my-app")).toBe(false);
		expect(packageNameFromDir("/tmp/My Cool App")).toBe("my-cool-app");
		expect(packageNameFromDir("/tmp/billing_api")).toBe("billing_api");
		expect(packageNameFromDir("/tmp/...")).toBe("my-app");
	});
});

describe("scaffoldApp starters", () => {
	it.each<ScaffoldFramework>(ALL_FRAMEWORKS)(
		"%s scaffolds locally without external CLIs and plans with zero manual edits",
		async (framework) => {
			const pm: PackageManager = framework === "bun" ? "bun" : "npm";
			const app = await scaffold(framework, `${framework}-app`, pm);
			expect(app).toBe(join(dir, `${framework}-app`));

			const pkg = await readJson(join(app, "package.json"));
			expect(pkg).toMatchObject({
				name: `${framework}-app`,
				type: "module",
				private: true,
			});
			expect(pkg.scripts).toHaveProperty("dev");
			expect(pkg.scripts).toHaveProperty("build");
			expect(await readJson(join(app, "tsconfig.json"))).toBeTruthy();

			const gitignore = await readFile(join(app, ".gitignore"), "utf8");
			expect(gitignore).toContain("node_modules");

			const project = await detectProject(app);
			expect(project.typescript).toBe(true);
			if (framework !== "node" && framework !== "bun") {
				expect(project.framework).toBe(framework);
			}

			const plan = await planInit({
				project,
				framework,
				basePath: "/api/billing",
				tunnel: false,
				database: "postgres",
				redis: "ioredis",
				answers: {},
				agents: [],
			});
			expect(plan.files.filter((file) => file.status === "manual")).toEqual([]);
		},
	);

	it("writes a tsx node app with an empty src for init's server file", async () => {
		const app = await scaffold("node");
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
		expect(await readdir(join(app, "src"))).toEqual([]);
	});

	it("writes a bun app that runs with bun --watch", async () => {
		const app = await scaffold("bun", "my-app", "bun");
		const pkg = await readJson(join(app, "package.json"));
		expect(pkg).toMatchObject({
			name: "my-app",
			type: "module",
			private: true,
			scripts: { dev: "bun --watch src/index.ts" },
		});
		expect(pkg.devDependencies).toHaveProperty("@types/bun");
		expect(pkg.devDependencies).not.toHaveProperty("tsx");
		expect(await readdir(join(app, "src"))).toEqual([]);
	});

	it("adapts Hono and Elysia starters to Bun or Node based on package manager", async () => {
		const honoNode = await scaffold("hono", "hono-node", "npm");
		const honoNodePkg = await readJson(join(honoNode, "package.json"));
		expect(honoNodePkg.dependencies).toHaveProperty("@hono/node-server");
		expect(honoNodePkg.scripts.dev).toContain("tsx watch");

		const honoBun = await scaffold("hono", "hono-bun", "bun");
		const honoBunPkg = await readJson(join(honoBun, "package.json"));
		expect(honoBunPkg.dependencies).not.toHaveProperty("@hono/node-server");
		expect(honoBunPkg.scripts.dev).toBe("bun --watch src/index.ts");

		const elysiaNode = await scaffold("elysia", "elysia-node", "npm");
		const elysiaNodePkg = await readJson(join(elysiaNode, "package.json"));
		expect(elysiaNodePkg.dependencies).toHaveProperty("@elysiajs/node");
		expect(await readFile(join(elysiaNode, "src/index.ts"), "utf8")).toContain(
			"adapter: node()",
		);

		const elysiaBun = await scaffold("elysia", "elysia-bun", "bun");
		const elysiaBunPkg = await readJson(join(elysiaBun, "package.json"));
		expect(elysiaBunPkg.dependencies).not.toHaveProperty("@elysiajs/node");
		expect(
			await readFile(join(elysiaBun, "src/index.ts"), "utf8"),
		).not.toContain("@elysiajs/node");
	});

	it.each<ScaffoldFramework>(["express", "hono", "elysia"])(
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

	it("writes .yarnrc.yml with node-modules linker when scaffolding with yarn", async () => {
		const yarnApp = await scaffold("nuxt", "yarn-app", "yarn");
		expect(await readFile(join(yarnApp, ".yarnrc.yml"), "utf8")).toBe(
			"nodeLinker: node-modules\n",
		);
		const npmApp = await scaffold("nuxt", "npm-app", "npm");
		expect(await readdir(npmApp)).not.toContain(".yarnrc.yml");
	});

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
		const error = await failure(
			scaffoldApp({
				cwd: dir,
				name: "my-app",
				framework: "node",
				packageManager: "npm",
				fixes: {
					retry: (name: string) => `senly init --yes --name ${name}`,
				},
			}),
		);
		expect(error.fix?.command).toBe("senly init --yes --name my-app-app");
	});

	it("refuses a file in the way", async () => {
		await writeFile(join(dir, "my-app"), "file");
		const error = await failure(scaffold("node"));
		expect(error.reason).toBe("file_exists");
	});
});

describe("Nuxt module setup", () => {
	const plan = async (
		app: string,
		options: Partial<Parameters<typeof planInit>[0]> = {},
	) =>
		planInit({
			project: await detectProject(app),
			framework: "nuxt",
			basePath: "/api/billing",
			tunnel: false,
			database: "postgres",
			redis: "ioredis",
			answers: {},
			agents: [],
			...options,
		});

	it("sets up one module and a standalone billing definition in a new Nuxt app", async () => {
		const app = await scaffold("nuxt", "acme-shop");
		const first = await plan(app);
		expect(first.billing).toBe("billing.ts");
		expect(first.install.packages).toEqual(
			expect.arrayContaining(["@senly/nuxt", "@senly/vue", "bullmq"]),
		);
		expect(first.install.packages).not.toContain("pg");
		expect(first.install.packages).not.toContain("ioredis");
		expect(
			first.files.some(
				(file) =>
					file.path.startsWith("server/") || file.path.startsWith("app/pages/"),
			),
		).toBe(false);
		const billing = first.files.find(
			(file) => file.path === first.billing,
		)?.after;
		expect(billing).toContain(
			'import { defineSenlyConfig } from "@senly/nuxt/config"',
		);
		expect(billing).toContain("export default defineSenlyConfig({");
		expect(billing).toContain('appName: "Acme Shop"');
		expect(billing).toContain("trustSocketAddress: true");
		const config = first.files.find(
			(file) => file.path === "nuxt.config.ts",
		)?.after;
		expect(config).toContain('modules: ["@senly/nuxt"]');
		expect(config).toContain("devtools: { enabled: true }");
		for (const file of first.files) {
			if (file.path === first.billing || file.path === "nuxt.config.ts")
				await writeFile(join(app, file.path), file.after);
		}
		const again = await plan(app);
		expect(
			again.files
				.filter(
					(file) =>
						file.path === first.billing || file.path === "nuxt.config.ts",
				)
				.map((file) => file.status),
		).toEqual(["unchanged", "unchanged"]);
		const tunnel = await plan(app, { tunnel: true });
		const patched = tunnel.files.find(
			(file) => file.path === first.billing,
		)?.after;
		expect(patched).toContain(
			'import { cloudflare } from "@senly/core/plugins";',
		);
		expect(patched).toContain("plugins: [cloudflare()]");
	});

	it("updates only the top-level modules in an existing JavaScript app and passes custom paths", async () => {
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({ dependencies: { nuxt: "4.7.1" } }),
		);
		await writeFile(
			join(dir, "nuxt.config.mjs"),
			"export default defineNuxtConfig({ test: { modules: ['nested'] }, modules: ['@nuxt/image'] })",
		);
		const setup = await plan(dir, {
			config: "server/config.js",
			basePath: "/charges",
		});
		const config = setup.files.find(
			(file) => file.path === "nuxt.config.mjs",
		)?.after;
		expect(config).toContain("test: { modules: ['nested'] }");
		expect(config).toContain(`modules: ["@senly/nuxt", '@nuxt/image']`);
		expect(config).toContain('config: "server/config.js"');
		expect(config).toContain('basePath: "/charges"');
		expect(setup.billing).toBe("server/config.js");
	});

	it.each([
		"modules: await resolveModules()",
		"senly: false",
		"senly: { config: './old.ts' }",
		"senly: { basePath: '/pay' }",
	])("leaves incompatible Nuxt settings untouched for %s", async (settings) => {
		const app = await scaffold("nuxt");
		const source = `export default defineNuxtConfig({ ${settings} })`;
		await writeFile(join(app, "nuxt.config.ts"), source);
		const setup = await plan(app);
		expect(
			setup.files.find((file) => file.path === "nuxt.config.ts"),
		).toMatchObject({
			status: "manual",
			after: source,
			manual: expect.stringContaining("@senly/nuxt"),
		});
	});

	it.each(["mysql", "upstash", "existing", "older"] as const)(
		"uses the manual Nuxt integration for %s",
		async (reason) => {
			const app = await scaffold("nuxt");
			if (reason === "existing") {
				await mkdir(join(app, "server/utils"), { recursive: true });
				await writeFile(
					join(app, "server/utils/billing.ts"),
					"export const billing = createSenly(options)",
				);
			}
			if (reason === "older")
				await writeFile(
					join(app, "package.json"),
					JSON.stringify({ dependencies: { nuxt: "^4.6.0" } }),
				);
			const setup = await plan(app, {
				database: reason === "mysql" ? "mysql" : "postgres",
				redis: reason === "upstash" ? "upstash" : "ioredis",
			});
			expect(setup.billing).toBe("server/utils/billing.ts");
			expect(setup.install.packages).not.toContain("@senly/nuxt");
			expect(
				setup.files.find((file) => file.path === "server/api/billing/[...].ts")
					?.after,
			).toContain("billing.handler");
		},
	);
});
