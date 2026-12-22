import { existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
	addComponent,
	addNitroPlugin,
	addServerHandler,
	addServerImports,
	addServerTemplate,
	addTypeTemplate,
	createResolver,
	defineNuxtModule,
	extendPages,
	getNitroVersion,
	tryResolveModule,
} from "@nuxt/kit";
import type { NuxtModule, NuxtPage } from "nuxt/schema";

export interface ModuleOptions {
	config?: string;
	basePath?: string;
	appName?: string;
	redisMount?: string;
	components?: boolean;
	pages?: false | { checkout?: boolean; portal?: boolean };
}

interface NitroTracing {
	externals?: { traceInclude?: string[] };
	traceDeps?: (string | RegExp)[];
}

const components = [
	"Checkout",
	"CustomerPortal",
	"PrepaidCredits",
	"UsageChart",
	"UsageSummary",
	"UsageMeters",
	"UsageEvents",
	"UsageAlerts",
	"UsageBreakdown",
];

function hasPage(routes: NuxtPage[], page: string, parent = ""): boolean {
	return routes.some((route) => {
		const path = route.path.startsWith("/")
			? route.path
			: parent + "/" + route.path;
		const [segment, param, ...rest] = path.split("/").filter(Boolean);
		if (segment === page && param?.startsWith(":") && rest.length === 0)
			return true;
		return (
			route.name === "senly-" + page ||
			hasPage(route.children ?? [], page, path)
		);
	});
}

const senlyModule: NuxtModule<ModuleOptions, ModuleOptions> =
	defineNuxtModule<ModuleOptions>({
		meta: {
			name: "@senly/nuxt",
			configKey: "senly",
			compatibility: { nuxt: "^4.7.0" },
		},
		defaults: {
			config: "./billing.ts",
			basePath: "/api/billing",
			components: true,
		},
		async setup(options, nuxt) {
			const { resolve } = createResolver(import.meta.url);
			const config = resolvePath(
				nuxt.options.rootDir,
				options.config ?? "./billing.ts",
			);
			if (!existsSync(config))
				throw new Error(`Senly billing configuration not found at ${config}.`);
			const { basePath = "/api/billing", redisMount } = options;
			if (!/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+$/.test(basePath)) {
				throw new Error(
					"Senly basePath must be an absolute route such as /api/billing.",
				);
			}
			if (
				redisMount !== undefined &&
				!/^[\w-]+(?::[\w-]+)*$/.test(redisMount)
			) {
				throw new Error("Senly redisMount must name a Nitro storage mount.");
			}
			const nitro = getNitroVersion(nuxt);
			if (nitro !== 2 && nitro !== 3)
				throw new Error("Senly requires Nitro on Node.js.");

			addServerTemplate({
				filename: "#senly/settings",
				getContents: () =>
					[
						`export { default as definition } from ${JSON.stringify(config)}`,
						`export const basePath = ${JSON.stringify(basePath)}`,
						`export const redisMount = ${JSON.stringify(redisMount)}`,
					].join("\n"),
			});
			addTypeTemplate(
				{
					filename: "types/senly.d.ts",
					getContents: () => `declare module "#senly/settings" {
        export const definition: typeof import(${JSON.stringify(config.replace(/\.[cm]?[jt]s$/, ""))}).default
        export const basePath: string
        export const redisMount: string | undefined
      }`,
				},
				{ nitro: true },
			);

			const viem = await tryResolveModule("viem", pathToFileURL(config));
			nuxt.hook("nitro:config", (settings) => {
				const tracing: typeof settings & NitroTracing = settings;
				if (nitro === 2 && viem) {
					const externals = (tracing.externals ??= {});
					(externals.traceInclude ??= []).push(viem);
				}
				if (nitro === 3) {
					tracing.traceDeps = [
						...(tracing.traceDeps ?? []),
						"bullmq",
						"pg",
						"drizzle-orm*",
						...(viem ? ["viem"] : []),
					];
				}
			});
			addServerHandler({
				route: `${basePath}/**`,
				handler: { nuxt: resolve("./runtime/server/handler") },
			});
			addNitroPlugin({
				nitro2: resolve("./runtime/server/plugin.nitro2"),
				nitro3: resolve("./runtime/server/plugin.nitro3"),
			});
			addServerImports({
				name: "useSenly",
				from: resolve("./runtime/server/billing"),
			});
			// Vite must process the component CSS before Nitro bundles the server.
			nuxt.options.build.transpile.push("@senly/vue", "@senly/ui");
			if (options.components) {
				const filePath = fileURLToPath(import.meta.resolve("@senly/vue"));
				for (const name of components) {
					addComponent({ name: "Senly" + name, export: name, filePath });
				}
			}
			const pages = options.pages;
			if (pages === false) return;
			nuxt.options.runtimeConfig.public.senly = {
				basePath,
				appName: options.appName,
			};
			extendPages((routes) => {
				for (const page of ["checkout", "portal"] as const) {
					const path = `/${page}/:token`;
					if (pages?.[page] === false || hasPage(routes, page)) continue;
					routes.push({
						name: "senly-" + page,
						path,
						file: resolve(`./runtime/pages/${page}.vue`),
					});
				}
			});
		},
	});
export default senlyModule;
