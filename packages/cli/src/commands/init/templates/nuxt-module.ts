import { DEFAULT_VERSION } from "@senly/core";

import { CliError } from "../../../core/errors";
import { findOptionsCalls } from "../../../upgrade/create-senly-options";
import { prependToArray, serverRouteDir } from "./shared";
import type { TemplateContext, TemplateFile } from "./types";

const moduleName = "@senly/nuxt";

export const nuxtModuleConfig = async (
	ctx: TemplateContext,
	billing: string | null,
	read: (path: string) => Promise<string | null>,
): Promise<string | undefined> => {
	const existing = billing?.includes("defineSenlyConfig");
	if (billing && !existing) return;
	const version = ctx.dependencies.nuxt;
	const minor = Number(/^[~^]?4\.(\d+)/.exec(version ?? "")?.[1]);
	const supported = minor >= 7 || version === "latest";
	if (!existing && !supported) return;
	let config = `nuxt.config.${ctx.ts ? "ts" : "js"}`;
	let source: string | null = null;
	for (const ext of ["ts", "js", "mjs", "mts", "cjs", "cts"]) {
		const path = `nuxt.config.${ext}`;
		source = await read(path);
		if (source !== null) {
			config = path;
			break;
		}
	}
	if (ctx.database !== "postgres" || ctx.redis !== "ioredis") {
		if (existing || source?.includes(moduleName)) {
			throw new CliError({
				reason: "invalid_arguments",
				message: "The Senly Nuxt module requires PostgreSQL and ioredis.",
				fix: {
					text: "Use --dialect postgres --redis ioredis or configure the billing route manually.",
				},
			});
		}
		return;
	}
	if (!existing) {
		for (const ext of ["ts", "js"]) {
			if ((await read(`${serverRouteDir(ctx.basePath)}/[...].${ext}`)) !== null)
				return;
		}
	}
	return config;
};

const nuxtBillingFile = (ctx: TemplateContext, path: string): TemplateFile => {
	const content = [
		'import { defineSenlyConfig } from "@senly/nuxt/config";',
		...(ctx.tunnel
			? ['import { cloudflare } from "@senly/core/plugins";']
			: []),
		"",
		"export default defineSenlyConfig({",
		`  version: ${JSON.stringify(DEFAULT_VERSION)},`,
		`  appName: ${JSON.stringify(ctx.appName)},`,
		`  basePath: ${JSON.stringify(ctx.basePath)},`,
		'  database: "postgres",',
		"  trustSocketAddress: true,",
		'  testClocks: process.env.NODE_ENV === "development",',
		...(ctx.tunnel ? ["  plugins: [cloudflare()],"] : []),
		"});",
		"",
	].join("\n");
	return {
		path,
		content,
		role: "billing",
		dependencies: [],
		done: (before) => before.includes("defineSenlyConfig"),
		manual: content,
	};
};

export const nuxtModule = (
	ctx: TemplateContext,
	config: string,
	app: TemplateFile,
) => {
	const billing = nuxtBillingFile(
		ctx,
		ctx.billing ?? (ctx.ts ? "billing.ts" : "billing.js"),
	);
	const options = [
		...(billing.path === "billing.ts"
			? []
			: [`config: ${JSON.stringify(billing.path)}`]),
		...(ctx.basePath === "/api/billing"
			? []
			: [`basePath: ${JSON.stringify(ctx.basePath)}`]),
	];
	const registration = `modules: ["${moduleName}"],`;
	const settings = `senly: { ${[`appName: ${JSON.stringify(ctx.appName)}`, ...options].join(", ")} },`;
	const fields = [registration, settings].join("\n  ");
	const mount: TemplateFile = {
		path: config,
		role: "mount",
		content: `export default defineNuxtConfig({\n  ${fields}\n});\n`,
		dependencies: [],
		done: () => false,
		patch: (before) => {
			const calls = findOptionsCalls(before, "defineNuxtConfig");
			const call = calls[0];
			if (
				!call ||
				calls.length > 1 ||
				call.hasUnknownKeys ||
				!/export\s+default\s+defineNuxtConfig\s*\(\s*$/.test(
					before.slice(0, call.openBrace),
				)
			)
				return null;
			const modules = call.properties.find((prop) => prop.key === "modules");
			const senly = call.properties.find((prop) => prop.key === "senly");
			if (senly) {
				const value = before.slice(senly.valueStart, senly.valueEnd);
				if (!value.startsWith("{") || !value.endsWith("}")) return null;
				const [settings] = findOptionsCalls(
					`defineNuxtConfig(${value})`,
					"defineNuxtConfig",
				);
				if (!settings || settings.hasUnknownKeys) return null;
				const field = (name: string, fallback: string) => {
					const property = settings.properties.find(
						(entry) => entry.key === name,
					);
					return property ? property.stringLiteralValue : fallback;
				};
				if (
					field("basePath", "/api/billing") !== ctx.basePath ||
					field("config", "billing.ts")?.replace(/^\.\//, "") !== billing.path
				)
					return null;
			}
			const additions: string[] = [];
			let next = before;
			if (!modules) {
				additions.push(registration);
			} else {
				const list = before.slice(modules.valueStart, modules.valueEnd);
				if (!list.startsWith("[") || !list.endsWith("]")) return null;
				if (
					list.includes(moduleName) &&
					!new RegExp(`(?:\\[|,)\\s*["']${moduleName}["']`).test(list)
				)
					return null;
				if (!list.includes(moduleName)) {
					const patched = prependToArray(
						list,
						/^\[/,
						JSON.stringify(moduleName),
					);
					if (!patched) return null;
					next =
						before.slice(0, modules.valueStart) +
						patched +
						before.slice(modules.valueEnd);
				}
			}
			if (!senly) additions.push(settings);
			if (additions.length === 0) return next;
			const at = call.openBrace + 1;
			return `${next.slice(0, at)}\n  ${additions.join("\n  ")}${next.slice(at)}`;
		},
		manual: `Add "${moduleName}" to the modules array in defineNuxtConfig.\n  ${settings}`,
	};
	return {
		files: [billing, mount, app],
		runtimeDependencies: [moduleName, "@senly/vue"],
	};
};
