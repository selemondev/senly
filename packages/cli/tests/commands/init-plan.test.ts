import { describe, expect, it } from "vitest";

import {
	appendEnv,
	type EnvKey,
	envKeys,
	maskEnv,
} from "../../src/commands/init/env";
import { installCommand, renderTree } from "../../src/commands/init/plan";
import { TEMPLATES } from "../../src/commands/init/templates";
import {
	addTunnelPlugin,
	importPath,
} from "../../src/commands/init/templates/shared";
import type { TemplateContext } from "../../src/commands/init/templates/types";
import type { FrameworkId } from "../../src/core/project";

const ctx: TemplateContext = {
	srcDir: true,
	basePath: "/api/billing",
	ts: true,
	appName: "Acme",
	tunnel: false,
	dependencies: {},
	database: "postgres",
	redis: "ioredis",
};

const paths = (framework: FrameworkId, overrides = {}): string[] =>
	TEMPLATES[framework]({ ...ctx, ...overrides }).files.map((file) => file.path);

describe("templates", () => {
	it.each<[FrameworkId, string[]]>([
		["next", ["src/lib/billing.ts", "src/app/api/billing/[...all]/route.ts"]],
		["nuxt", ["server/utils/billing.ts", "server/api/billing/[...].ts"]],
		[
			"sveltekit",
			[
				"src/lib/server/billing.ts",
				"src/routes/api/billing/[...path]/+server.ts",
			],
		],
		["astro", ["src/lib/billing.ts", "src/pages/api/billing/[...all].ts"]],
		[
			"react-router",
			[
				"app/lib/billing.server.ts",
				"app/routes/api.billing.$.ts",
				"app/routes.ts",
			],
		],
		["remix", ["app/lib/billing.server.ts", "app/routes/api.billing.$.ts"]],
		[
			"solid-start",
			["src/lib/billing.ts", "src/routes/api/billing/[...all].ts"],
		],
		["tanstack-start", ["src/lib/billing.ts", "src/routes/api/billing/$.ts"]],
		["waku", ["src/lib/billing.ts", "src/pages/_api/api/billing/[...all].ts"]],
		["express", ["src/billing.ts", "src/index.ts"]],
		["hono", ["src/billing.ts", "src/index.ts"]],
		["elysia", ["src/billing.ts", "src/index.ts"]],
		["nitro", ["server/utils/billing.ts", "server/api/billing/[...].ts"]],
		["node", ["src/billing.ts", "src/index.ts"]],
		["bun", ["src/billing.ts", "src/index.ts"]],
	])("%s writes the billing file and its route", (framework, expected) => {
		expect(paths(framework)).toEqual(expected);
		const mount = TEMPLATES[framework](ctx).files.find(
			(file) => file.role === "mount",
		);
		expect(mount?.content).toContain("billing.handler");
	});

	it.each<[FrameworkId, string, string]>([
		["next", 'trustedIpHeaders: ["x-forwarded-for"]', "trustSocketAddress"],
		[
			"react-router",
			'trustedIpHeaders: ["x-forwarded-for"]',
			"trustSocketAddress",
		],
		["remix", 'trustedIpHeaders: ["x-forwarded-for"]', "trustSocketAddress"],
		[
			"tanstack-start",
			'trustedIpHeaders: ["x-forwarded-for"]',
			"trustSocketAddress",
		],
		["waku", 'trustedIpHeaders: ["x-forwarded-for"]', "trustSocketAddress"],
		["nuxt", "trustSocketAddress: true", "trustedIpHeaders"],
		["nitro", "trustSocketAddress: true", "trustedIpHeaders"],
		["sveltekit", "trustSocketAddress: true", "trustedIpHeaders"],
		["astro", "trustSocketAddress: true", "trustedIpHeaders"],
		["solid-start", "trustSocketAddress: true", "trustedIpHeaders"],
		["express", "trustSocketAddress: true", "trustedIpHeaders"],
		["hono", "trustSocketAddress: true", "trustedIpHeaders"],
		["elysia", "trustSocketAddress: true", "trustedIpHeaders"],
		["node", "trustSocketAddress: true", "trustedIpHeaders"],
		["bun", "trustSocketAddress: true", "trustedIpHeaders"],
	])(
		"%s sets a client IP source in the billing file so production starts",
		(framework, expected, absent) => {
			const billing = TEMPLATES[framework](ctx).files.find(
				(file) => file.role === "billing",
			);
			expect(billing?.content).toContain(expected);
			expect(billing?.content).not.toContain(absent);
		},
	);

	it.each<[FrameworkId, string]>([
		[
			"sveltekit",
			"billing.handler(request, { remoteAddress: getClientAddress() })",
		],
		["astro", "billing.handler(request, { remoteAddress: clientAddress })"],
		[
			"solid-start",
			"billing.handler(request, { remoteAddress: clientAddress })",
		],
		["nuxt", "remoteAddress: getRequestIP(event)"],
		["hono", "billing.handler(c.req.raw, c.env)"],
		["elysia", "({ request, server }) => billing.handler(request, server)"],
		["node", "billing.handler(request, env)"],
		["bun", '"/api/billing/*": billing.handler,'],
	])("%s passes the connection to billing.handler", (framework, expected) => {
		const mount = TEMPLATES[framework](ctx).files.find(
			(file) => file.role === "mount",
		);
		expect(mount?.content).toContain(expected);
	});

	it("follows the base path, the layout and the language", () => {
		expect(
			paths("next", { srcDir: false, basePath: "/billing", ts: false }),
		).toEqual(["lib/billing.js", "app/billing/[...all]/route.js"]);
		expect(paths("nuxt", { basePath: "/billing" })).toEqual([
			"server/utils/billing.ts",
			"server/routes/billing/[...].ts",
		]);
		expect(paths("node", { srcDir: false })).toEqual([
			"billing.ts",
			"index.ts",
		]);
	});

	it("imports an existing billing file instead of its own", () => {
		const files = TEMPLATES.sveltekit({
			...ctx,
			billing: "src/billing.ts",
		}).files;
		expect(files[0]?.path).toBe("src/billing.ts");
		expect(files[1]?.content).toContain(
			'import { billing } from "../../../../billing";',
		);
		expect(TEMPLATES.sveltekit(ctx).files[1]?.content).toContain(
			'import { billing } from "$lib/server/billing";',
		);
	});

	it("leaves type annotations out of JavaScript files", () => {
		for (const template of Object.values(TEMPLATES)) {
			for (const file of template({ ...ctx, ts: false }).files) {
				expect(file.path).toMatch(/\.js$/);
				expect(file.content).not.toMatch(
					/import type|: Request\b|!\)|satisfies/,
				);
			}
		}
	});

	it("imports with the .js extension in plain Node JavaScript", () => {
		const index = TEMPLATES.express({ ...ctx, ts: false }).files[1];
		expect(index?.content).toContain('import { billing } from "./billing.js";');
	});

	it("patches an Express app right after it is created", () => {
		const index = TEMPLATES.express(ctx).files[1];
		const before = `import express from "express";\n\nconst server = express();\nserver.use(express.json());\n`;
		expect(index?.patch?.(before)).toBe(
			`import express from "express";\nimport { getRequestListener } from "@hono/node-server";\nimport { billing } from "./billing";\n\nconst server = express();\n// Keep the billing route above express.json().\nserver.all("/api/billing/*splat", getRequestListener(billing.handler));\nserver.use(express.json());\n`,
		);
		expect(index?.patch?.("module.exports = 1;\n")).toBeNull();
	});

	it("adds the route to React Router's route list", () => {
		const routes = TEMPLATES["react-router"](ctx).files[2];
		const before = `import { type RouteConfig, index } from "@react-router/dev/routes";\n\nexport default [index("routes/home.tsx")] satisfies RouteConfig;\n`;
		expect(routes?.patch?.(before)).toBe(
			`import { type RouteConfig, index, route } from "@react-router/dev/routes";\n\nexport default [route("api/billing/*", "routes/api.billing.$.ts"), index("routes/home.tsx")] satisfies RouteConfig;\n`,
		);
		expect(routes?.done?.("export default flatRoutes();")).toBe(true);
	});
});

describe("framework variants", () => {
	const mount = (
		framework: FrameworkId,
		dependencies: Record<string, string>,
	): string =>
		TEMPLATES[framework]({ ...ctx, dependencies }).files.find(
			(file) => file.role === "mount",
		)?.content ?? "";

	it("uses Express 4 wildcard syntax below version 5", () => {
		const v4 = mount("express", { express: "^4.21.2" });
		expect(v4).toContain(
			'app.all("/api/billing/*", getRequestListener(billing.handler));',
		);
		expect(v4).not.toContain("splat");
		expect(mount("express", { express: "^5.1.0" })).toContain(
			'app.all("/api/billing/*splat", getRequestListener(billing.handler));',
		);
		const patched = TEMPLATES.express({
			...ctx,
			dependencies: { express: "~4.18.0" },
		}).files[1]?.patch?.(
			`import express from "express";\nconst app = express();\n`,
		);
		expect(patched).toContain('app.all("/api/billing/*", ');
	});

	it("writes an h3 handler for nitropack and the Nitro v3 API for nitro", () => {
		const v2 = mount("nitro", { nitropack: "^2.11.0" });
		expect(v2).toContain(
			"export default defineEventHandler((event) =>\n  billing.handler(toWebRequest(event), {\n    remoteAddress: getRequestIP(event),\n  }),\n);",
		);
		expect(v2).not.toContain('from "nitro"');
		const v3 = mount("nitro", { nitro: "^3.0.0" });
		expect(v3).toContain('import { defineHandler } from "nitro";');
		expect(v3).toContain(
			"billing.handler(event.req, { remoteAddress: event.req.ip })",
		);
	});

	it("imports createFileRoute from the router of the Start variant", () => {
		expect(
			mount("tanstack-start", { "@tanstack/solid-start": "^1.0.0" }),
		).toContain('import { createFileRoute } from "@tanstack/solid-router";');
		expect(
			mount("tanstack-start", { "@tanstack/react-start": "^1.0.0" }),
		).toContain('import { createFileRoute } from "@tanstack/react-router";');
		expect(mount("tanstack-start", { "@tanstack/start": "^1.0.0" })).toContain(
			'import { createFileRoute } from "@tanstack/react-router";',
		);
	});
});

describe("billing file", () => {
	const billing = (overrides: Partial<TemplateContext> = {}) =>
		TEMPLATES.hono({ ...ctx, ...overrides }).files.find(
			(file) => file.role === "billing",
		);

	it("doesn't open a Redis connection when it's imported", () => {
		expect(billing()?.content).toMatch(
			/new Redis\(process\.env\.REDIS_URL!, \{ lazyConnect: true \}\)/,
		);
	});

	it.each<
		[TemplateContext["database"], TemplateContext["redis"], string[], string[]]
	>([
		[
			"postgres",
			"ioredis",
			[
				'import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";',
				'import { Redis } from "ioredis";',
				'import { Pool } from "pg";',
			],
			["@senly/redis", "ioredis", "pg"],
		],
		[
			"mysql",
			"ioredis",
			[
				'import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";',
				'import { Redis } from "ioredis";',
				'import { createPool } from "mysql2/promise";',
			],
			["@senly/redis", "ioredis", "mysql2"],
		],
		[
			"postgres",
			"upstash",
			[
				'import { upstashAdapter } from "@senly/redis/upstash-adapter";',
				'import { Redis } from "@upstash/redis";',
				'import { Pool } from "pg";',
			],
			["@senly/redis", "@upstash/redis", "pg"],
		],
		[
			"mysql",
			"upstash",
			[
				'import { upstashAdapter } from "@senly/redis/upstash-adapter";',
				'import { Redis } from "@upstash/redis";',
				'import { createPool } from "mysql2/promise";',
			],
			["@senly/redis", "@upstash/redis", "mysql2"],
		],
	])("%s with %s imports what it uses", (database, redis, imports, deps) => {
		const file = billing({ database, redis });
		const lines = file?.content
			.split("\n")
			.filter((line) => line.startsWith("import "));
		expect(lines).toEqual([
			'import { createSenly } from "@senly/core";',
			...imports,
		]);
		expect(file?.dependencies).toEqual(deps);
	});

	it("passes a mysql2 pool built from DATABASE_URL", () => {
		expect(billing({ database: "mysql" })?.content).toContain(
			"  database: createPool({ uri: process.env.DATABASE_URL }),",
		);
	});

	it("gives Upstash a REST client and BullMQ the TCP URL", () => {
		const content = billing({ redis: "upstash" })?.content;
		expect(content).toContain("url: process.env.UPSTASH_REDIS_REST_URL!,");
		expect(content).toContain("token: process.env.UPSTASH_REDIS_REST_TOKEN!,");
		expect(content).toContain(
			"  queueConnection: { url: process.env.REDIS_URL! },",
		);
	});

	it("leaves out non-null assertions in JavaScript", () => {
		expect(billing({ redis: "upstash", ts: false })?.content).not.toContain(
			"!",
		);
	});
});

describe("addTunnelPlugin", () => {
	it("adds a plugins list to a createSenly call without one", () => {
		const source = `import { createSenly } from "@senly/core";\n\nexport const billing = createSenly({\n  appName: "Acme",\n});\n`;
		expect(addTunnelPlugin(source)).toBe(
			`import { createSenly } from "@senly/core";\nimport { cloudflare } from "@senly/core/plugins";\n\nexport const billing = createSenly({\n  appName: "Acme",\n  plugins: [cloudflare()],\n});\n`,
		);
	});

	it("joins an existing plugins list and import", () => {
		const source = `import { createSenly } from "@senly/core";\nimport { betterAuth } from "@senly/core/plugins";\n\nexport const billing = createSenly({\n\tplugins: [\n\t\tbetterAuth({ auth }),\n\t],\n});\n`;
		expect(addTunnelPlugin(source)).toBe(
			`import { createSenly } from "@senly/core";\nimport { betterAuth, cloudflare } from "@senly/core/plugins";\n\nexport const billing = createSenly({\n\tplugins: [\n\t\tcloudflare(),\n\t\tbetterAuth({ auth }),\n\t],\n});\n`,
		);
	});

	it("leaves a file that already has it alone", () => {
		const source = "createSenly({ plugins: [cloudflare()] })";
		expect(addTunnelPlugin(source)).toBe(source);
	});
});

describe("appendEnv", () => {
	it("appends only the keys no env file sets yet", () => {
		const result = appendEnv(
			"A=1\nexport DATABASE_URL=postgres://x",
			[
				{ key: "DATABASE_URL", value: "" },
				{ key: "REDIS_URL", value: "redis://localhost:6379" },
				{ key: "SENLY_WEBHOOK_SECRET", value: "" },
				{ key: "NAME", value: "has space" },
			],
			{ SENLY_WEBHOOK_SECRET: "from .env.local" },
		);
		expect(result.content).toBe(
			`A=1\nexport DATABASE_URL=postgres://x\n\n# Senly\nREDIS_URL=redis://localhost:6379\nNAME="has space"\n`,
		);
		expect(result.added).toEqual(["REDIS_URL", "NAME"]);
		expect(result.empty).toEqual([]);
	});

	it("reports keys that are already there but empty", () => {
		const result = appendEnv(
			"# Senly\nDATABASE_URL=\nREDIS_URL=redis://localhost:6379",
			[
				{ key: "DATABASE_URL", value: "" },
				{ key: "REDIS_URL", value: "" },
				{ key: "TOKEN", value: "" },
			],
			{},
		);
		expect(result.content).toBe(
			"# Senly\nDATABASE_URL=\nREDIS_URL=redis://localhost:6379\nTOKEN=\n",
		);
		expect(result.empty).toEqual(["DATABASE_URL", "TOKEN"]);
	});

	it("generates a fresh 32-byte webhook secret", () => {
		const secret = (keys: EnvKey[]) =>
			keys.find((key) => key.key === "SENLY_WEBHOOK_SECRET")?.value;
		const input = {
			answers: {},
			tunnel: false,
			appUrl: "http://localhost:3000",
			database: "postgres" as const,
			redis: "ioredis" as const,
		};
		const first = secret(envKeys(input));
		expect(first).toMatch(/^[0-9a-f]{64}$/);
		expect(secret(envKeys(input))).not.toBe(first);
	});

	it("masks every value it previews", () => {
		expect(maskEnv("# c\nA=secret\nexport B = 'x y'\nEMPTY=\n\nC=1\r\n")).toBe(
			"# c\nA=•••\nexport B =•••\nEMPTY=\n\nC=•••\r\n",
		);
	});
});

describe("plan helpers", () => {
	it("uses each package manager's add command", () => {
		expect(installCommand("npm", ["a"])).toEqual(["npm", "install", "a"]);
		expect(installCommand("pnpm", ["a"])).toEqual(["pnpm", "add", "a"]);
		expect(installCommand("bun", ["a"])).toEqual(["bun", "add", "a"]);
	});

	it("draws the files as a tree", () => {
		expect(
			renderTree([
				{ path: "lib/billing.ts", label: "new" },
				{ path: "app/api/route.ts", label: "new" },
				{ path: ".env", label: "edit" },
			]),
		).toBe(
			[
				"├─ lib/",
				"│  └─ billing.ts  new",
				"├─ app/",
				"│  └─ api/",
				"│     └─ route.ts  new",
				"└─ .env  edit",
			].join("\n"),
		);
	});

	it("resolves imports between project paths", () => {
		expect(
			importPath("app/api/billing/[...all]/route.ts", "lib/billing.ts"),
		).toBe("../../../../lib/billing");
		expect(
			importPath("src/index.ts", "src/billing.ts", { extension: true }),
		).toBe("./billing.ts");
	});
});
