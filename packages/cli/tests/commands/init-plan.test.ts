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
		[
			"next",
			[
				"src/lib/billing.ts",
				"src/app/api/billing/[...all]/route.ts",
				"src/app/checkout/[token]/checkout-view.tsx",
				"src/app/checkout/[token]/page.tsx",
				"src/app/portal/[token]/portal-view.tsx",
				"src/app/portal/[token]/page.tsx",
			],
		],
		[
			"nuxt",
			[
				"server/utils/billing.ts",
				"server/api/billing/[...].ts",
				"app/pages/checkout/[token].vue",
				"app/pages/portal/[token].vue",
				"app/app.vue",
			],
		],
		[
			"sveltekit",
			[
				"src/lib/server/billing.ts",
				"src/routes/api/billing/[...path]/+server.ts",
				"src/routes/checkout/[token]/+page.svelte",
				"src/routes/portal/[token]/+page.svelte",
			],
		],
		["astro", ["src/lib/billing.ts", "src/pages/api/billing/[...all].ts"]],
		[
			"react-router",
			[
				"app/lib/billing.server.ts",
				"app/routes/api.billing.$.ts",
				"app/routes.ts",
				"app/routes/checkout.$token.tsx",
				"app/routes/portal.$token.tsx",
				"vite.config.ts",
			],
		],
		[
			"remix",
			[
				"app/lib/billing.server.ts",
				"app/routes/api.billing.$.ts",
				"app/routes/checkout.$token.tsx",
				"app/routes/portal.$token.tsx",
				"vite.config.ts",
			],
		],
		[
			"solid-start",
			["src/lib/billing.ts", "src/routes/api/billing/[...all].ts"],
		],
		[
			"tanstack-start",
			[
				"src/lib/billing.ts",
				"src/routes/api/billing/$.ts",
				"src/routes/checkout.$token.tsx",
				"src/routes/portal.$token.tsx",
				"vite.config.ts",
			],
		],
		[
			"waku",
			[
				"src/lib/billing.ts",
				"src/pages/_api/api/billing/[...all].ts",
				"src/components/checkout-view.tsx",
				"src/pages/checkout/[token].tsx",
				"src/components/portal-view.tsx",
				"src/pages/portal/[token].tsx",
			],
		],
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
		).toEqual([
			"lib/billing.js",
			"app/billing/[...all]/route.js",
			"app/checkout/[token]/checkout-view.jsx",
			"app/checkout/[token]/page.jsx",
			"app/portal/[token]/portal-view.jsx",
			"app/portal/[token]/page.jsx",
		]);
		expect(paths("nuxt", { basePath: "/billing", srcDir: false })).toEqual([
			"server/utils/billing.ts",
			"server/routes/billing/[...].ts",
			"pages/checkout/[token].vue",
			"pages/portal/[token].vue",
			"app.vue",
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
			'const { billing } = await import("../../../../billing");',
		);
	});

	it("loads the SvelteKit billing file through the lib alias of the installed kit", () => {
		const route = (kit: string) =>
			TEMPLATES.sveltekit({ ...ctx, dependencies: { "@sveltejs/kit": kit } })
				.files[1]?.content;
		expect(route("^3.2.0")).toContain(
			'const { billing } = await import("#lib/server/billing");',
		);
		expect(route("^2.20.0")).toContain(
			'const { billing } = await import("$lib/server/billing");',
		);
		expect(route("^3.2.0")).not.toMatch(/^import \{ billing \}/m);
	});

	it("leaves type annotations out of JavaScript files", () => {
		for (const template of Object.values(TEMPLATES)) {
			for (const file of template({ ...ctx, ts: false }).files) {
				expect(file.path).toMatch(/\.(js|jsx|vue|svelte)$/);
				expect(file.content).not.toMatch(
					/import type|: Request\b|!\)|satisfies|lang="ts"|as const|<(Checkout|CustomerPortal)Client/,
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

	it("adds the billing, checkout and portal routes to React Router's route list", () => {
		const routes = TEMPLATES["react-router"](ctx).files[2];
		const before = `import { type RouteConfig, index } from "@react-router/dev/routes";\n\nexport default [index("routes/home.tsx")] satisfies RouteConfig;\n`;
		expect(routes?.patch?.(before)).toBe(
			`import { type RouteConfig, index, route } from "@react-router/dev/routes";\n\nexport default [route("api/billing/*", "routes/api.billing.$.ts"), route("checkout/:token", "routes/checkout.$token.tsx"), route("portal/:token", "routes/portal.$token.tsx"), index("routes/home.tsx")] satisfies RouteConfig;\n`,
		);
		expect(routes?.done?.("export default flatRoutes();")).toBe(true);
		const billingOnly = `import { type RouteConfig, route } from "@react-router/dev/routes";\n\nexport default [route("api/billing/*", "routes/api.billing.$.ts")] satisfies RouteConfig;\n`;
		expect(routes?.done?.(billingOnly)).toBe(false);
		expect(routes?.patch?.(billingOnly)).toBe(
			`import { type RouteConfig, route } from "@react-router/dev/routes";\n\nexport default [route("checkout/:token", "routes/checkout.$token.tsx"), route("portal/:token", "routes/portal.$token.tsx"), route("api/billing/*", "routes/api.billing.$.ts")] satisfies RouteConfig;\n`,
		);
		const withoutPortal = `import { type RouteConfig, route } from "@react-router/dev/routes";\n\nexport default [route("api/billing/*", "routes/api.billing.$.ts"), route("checkout/:token", "routes/checkout.$token.tsx")] satisfies RouteConfig;\n`;
		expect(routes?.done?.(withoutPortal)).toBe(false);
		expect(routes?.patch?.(withoutPortal)).toBe(
			`import { type RouteConfig, route } from "@react-router/dev/routes";\n\nexport default [route("portal/:token", "routes/portal.$token.tsx"), route("api/billing/*", "routes/api.billing.$.ts"), route("checkout/:token", "routes/checkout.$token.tsx")] satisfies RouteConfig;\n`,
		);
	});
});

describe("checkout and portal pages", () => {
	const page = (framework: FrameworkId, overrides = {}) =>
		TEMPLATES[framework]({ ...ctx, ...overrides }).files.filter(
			(file) => file.role === "page",
		);
	const source = (framework: FrameworkId, segment: string) =>
		page(framework)
			.filter((file) => file.path.includes(segment))
			.map((file) => file.content)
			.join("\n");

	const frameworks: [FrameworkId, string][] = [
		["next", "@senly/react"],
		["react-router", "@senly/react"],
		["remix", "@senly/react"],
		["tanstack-start", "@senly/react"],
		["waku", "@senly/react"],
		["nuxt", "@senly/vue"],
		["sveltekit", "@senly/svelte"],
	];

	it.each(frameworks)(
		"%s loads the session by its token through the Checkout client",
		(framework, ui) => {
			const checkout = source(framework, "checkout");
			expect(
				page(framework).every((file) => file.dependencies.includes(ui)),
			).toBe(true);
			expect(checkout).toContain(`from "${ui}"`);
			expect(checkout).toContain(`import "${ui}/styles.css";`);
			expect(checkout).toContain('apiURL: "/api/billing"');
			expect(checkout).toMatch(
				/token(,|: String\(route\.params\.token\)|: page\.params\.token)/,
			);
			expect(checkout).toContain("no-referrer");
			expect(checkout).toContain("Acme");
			expect(checkout).not.toMatch(/\bprice\b|\btotal\b/);
		},
	);

	it.each(frameworks)(
		"%s loads the portal session by its token through the CustomerPortal client",
		(framework, ui) => {
			const portal = source(framework, "portal");
			expect(portal).toContain("createCustomerPortalClient({");
			expect(portal).toContain(`from "${ui}"`);
			expect(portal).toContain(`import "${ui}/styles.css";`);
			expect(portal).toContain('apiURL: "/api/billing"');
			expect(portal).toMatch(
				/token(,|: String\(route\.params\.token\)|: page\.params\.token)/,
			);
			expect(portal).toContain("destroy()");
			expect(portal).toContain("no-referrer");
			expect(portal).toMatch(
				/<CustomerPortal (v-if="client" :client|\{client\}|client=\{client\})/,
			);
			expect(portal).not.toMatch(/<Checkout\b|merchant/);
		},
	);

	it("treats a portal page that already renders CustomerPortal as done", () => {
		const portal = page("next").find((file) =>
			file.path.endsWith("portal-view.tsx"),
		);
		expect(portal?.done?.("<CustomerPortal client={client} />")).toBe(true);
		expect(portal?.done?.("<Checkout client={client} />")).toBe(false);
	});

	it.each<FrameworkId>(["astro", "solid-start", "express", "hono", "node"])(
		"%s writes no checkout or portal page without a Senly UI package",
		(framework) => {
			expect(page(framework)).toEqual([]);
		},
	);

	it("writes no checkout or portal page for the Solid variant of TanStack Start", () => {
		expect(
			page("tanstack-start", {
				dependencies: { "@tanstack/solid-start": "^1.0.0" },
			}),
		).toEqual([]);
	});

	it("keeps the Senly React packages in the Vite server build", () => {
		const vite = TEMPLATES["react-router"](ctx).files.find(
			(file) => file.path === "vite.config.ts",
		);
		expect(vite?.patchOnly).toBe(true);
		const config = `import { reactRouter } from "@react-router/dev/vite";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [reactRouter()],\n});\n`;
		expect(vite?.patch?.(config)).toBe(
			`import { reactRouter } from "@react-router/dev/vite";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  ssr: { noExternal: ["@senly/react", "@senly/ui"] },\n  plugins: [reactRouter()],\n});\n`,
		);
		expect(
			vite?.patch?.(
				`export default defineConfig({\n  ssr: { noExternal: ["other"] },\n});\n`,
			),
		).toBe(
			`export default defineConfig({\n  ssr: { noExternal: ["@senly/react", "@senly/ui", "other"] },\n});\n`,
		);
		expect(
			vite?.patch?.(
				`export default defineConfig(({ mode }) => ({\n  ssr: {\n    target: "node",\n  },\n}));\n`,
			),
		).toBe(
			`export default defineConfig(({ mode }) => ({\n  ssr: {\n    noExternal: ["@senly/react", "@senly/ui"],\n    target: "node",\n  },\n}));\n`,
		);
		expect(vite?.patch?.("export default { noExternal: true };\n")).toBeNull();
		expect(vite?.patch?.("module.exports = {};\n")).toBeNull();
	});

	it("swaps Nuxt's welcome screen for the page router", () => {
		const app = TEMPLATES.nuxt(ctx).files.find(
			(file) => file.path === "app/app.vue",
		);
		const before = `<template>\n  <div>\n    <NuxtRouteAnnouncer />\n    <NuxtWelcome />\n  </div>\n</template>\n`;
		expect(app?.patch?.(before)).toBe(
			`<template>\n  <div>\n    <NuxtRouteAnnouncer />\n    <NuxtPage />\n  </div>\n</template>\n`,
		);
		expect(
			app?.done?.("<template><NuxtLayout><NuxtPage /></NuxtLayout></template>"),
		).toBe(true);
		expect(app?.patch?.("<template><main /></template>")).toBeNull();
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
		const content = billing({ database: "mysql" })?.content;
		expect(content).toContain("uri: process.env.DATABASE_URL");
		expect(content).toContain(
			"serverPublicKey: process.env.MYSQL_SERVER_PUBLIC_KEY",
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
				{ key: "SENLY_SECRET", value: "" },
				{ key: "NAME", value: "has space" },
			],
			{ SENLY_SECRET: "from .env.local" },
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
			keys.find((key) => key.key === "SENLY_SECRET")?.value;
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
