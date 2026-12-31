import { isIP } from "node:net";

import * as z from "zod";

import { cloudflareApi } from "../cloudflare/api";
import {
	deployStudio,
	inspectStudio,
	type StudioTarget,
} from "../cloudflare/deploy";
import { discoverConfig } from "../core/config";
import { CliError } from "../core/errors";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";

const production = {
	type: "boolean",
	summary: "Use the production Studio hostname and require owner sign-in",
} as const;
const invalid = (message: string) =>
	new CliError({ reason: "invalid_config", message });
const credentials = () => {
	const accountId = process.env.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID?.trim();
	const apiToken = process.env.SENLY_TUNNEL_CLOUDFLARE_TOKEN?.trim();
	if (!accountId || !/^[a-zA-Z0-9_-]+$/.test(accountId) || !apiToken)
		throw invalid(
			"Set SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID and SENLY_TUNNEL_CLOUDFLARE_TOKEN for deployment.",
		);
	return { accountId, apiToken };
};

const hostname = z
	.hostname()
	.refine(
		(host) =>
			!isIP(host) &&
			host.includes(".") &&
			URL.parse("https://" + host)?.hostname === host,
	);
const settings = z.object({
	studio: z.object({ hostname, owner: z.email().optional() }).optional(),
	callbacks: z.object({ hostname }).optional(),
});

async function project(
	cwd: string,
	config: string | undefined,
	production: boolean,
) {
	const loaded = await discoverConfig({ cwd, config, production });
	const options = loaded.instance.options;
	const plugin = options.plugins?.find((p) => p.id === "tunnel");
	if (!plugin)
		throw invalid("Add cloudflare() to the plugins in the billing file.");
	const parsed = settings.safeParse(plugin.cloudflare);
	if (!parsed.success)
		throw invalid(
			"Check the Cloudflare hostnames and update @senly/core to a version that supports Studio deployment.",
		);
	const { studio, callbacks } = parsed.data;
	const shared =
		studio !== undefined && callbacks?.hostname === studio.hostname;
	return {
		shared,
		plugin,
		options,
		studio,
		callbacks,
		appName: options.appName || "Senly",
	};
}

function studioTarget(
	appName: string,
	studio: { hostname: string; owner?: string },
	production: boolean,
): StudioTarget {
	if (!production)
		return { mode: "development", appName, hostname: studio.hostname };
	const key = process.env.SENLY_CLOUDFLARE_STUDIO_RELAY_KEY;
	if (!studio.owner)
		throw invalid(
			"Set owner (studio.owner for separate hostnames) or SENLY_CLOUDFLARE_STUDIO_OWNER to the owner's email address.",
		);
	if (
		!key ||
		key.length !== 43 ||
		Buffer.from(key, "base64url").toString("base64url") !== key ||
		key === process.env.SENLY_TUNNEL_CLOUDFLARE_RELAY_KEY
	)
		throw invalid(
			"Set SENLY_CLOUDFLARE_STUDIO_RELAY_KEY to a separate 32-byte random secret encoded as base64url.",
		);
	return {
		mode: "production",
		appName,
		hostname: studio.hostname,
		owner: studio.owner,
		key,
	};
}

const status = defineCommand({
	name: "status",
	summary: "Show configured Studio and callback URLs",
	context: ["billing-file"],
	options: {
		production,
		remote: {
			type: "boolean",
			summary: "Check the Worker and hostname in the Cloudflare account",
		},
	},
	result: t.object({
		studio: t.nullable(t.string()),
		callbacks: t.nullable(t.string()),
		deployment: t.enum([
			"unchecked",
			"missing",
			"unattached",
			"development",
			"production",
		]),
	}),
	run: async ({ cwd, options, output }) => {
		const { studio, callbacks, appName } = await project(
			cwd,
			options.config,
			options.production,
		);
		let deployment = "unchecked";
		if (options.remote && studio) {
			const { worker, attached } = await inspectStudio(
				cloudflareApi(credentials()),
				{ hostname: studio.hostname, appName },
			);
			deployment = !worker
				? "missing"
				: !attached
					? "unattached"
					: (worker.get("STUDIO_MODE") ?? "unchecked");
		}
		const json = {
			studio: studio ? "https://" + studio.hostname : null,
			callbacks:
				callbacks && !options.production
					? "https://" + callbacks.hostname
					: null,
			deployment,
		};
		output.rows([
			["Studio", json.studio ?? "Local only"],
			["Studio deployment", deployment],
			["Callbacks", json.callbacks ?? "Billing URL"],
		]);
		return { json };
	},
});

const deployment = t.object({
	url: t.string(),
	workerName: t.string(),
	uploaded: t.boolean(),
});
const deploy = defineCommand({
	name: "deploy",
	summary: "Deploy configured Workers to the merchant account",
	context: ["billing-file"],
	options: {
		production,
		"studio-only": { type: "boolean", summary: "Deploy only Studio" },
		"callbacks-only": {
			type: "boolean",
			summary: "Deploy only registered test callbacks",
		},
	},
	examples: [
		"npx @senly/cli cloudflare deploy",
		"npx @senly/cli cloudflare deploy --production",
	],
	notes: [
		"Set SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID and SENLY_TUNNEL_CLOUDFLARE_TOKEN for deployment.",
		"Set hostname in cloudflare() or set SENLY_CLOUDFLARE_HOSTNAME to host Studio and test callbacks together.",
		"Production requires NODE_ENV=production, owner, SENLY_CLOUDFLARE_STUDIO_RELAY_KEY and One-time PIN in Cloudflare Zero Trust.",
		`Start the connector with ${cli("studio", "--production")}. Live callbacks use the billing URL.`,
	],
	result: t.object({
		studio: t.nullable(deployment),
		callbacks: t.nullable(deployment),
	}),
	run: async ({ cwd, options, output }) => {
		const prod = options.production;
		const onlyStudio = options["studio-only"] || prod;
		const onlyCallbacks = options["callbacks-only"];
		if (onlyStudio && onlyCallbacks)
			throw new CliError({
				reason: "invalid_arguments",
				message:
					"--callbacks-only cannot be combined with --production or --studio-only.",
			});
		const {
			shared,
			plugin,
			studio,
			callbacks,
			appName,
			options: billing,
		} = await project(cwd, options.config, prod);
		if (
			prod
				? process.env.NODE_ENV !== "production"
				: !["development", "dev"].includes(process.env.NODE_ENV ?? "")
		)
			throw invalid(
				prod
					? "Set NODE_ENV=production for production deployment."
					: "Set NODE_ENV=development for development deployment. Production Studio requires --production.",
			);
		if (shared && !prod && (onlyStudio || onlyCallbacks))
			throw new CliError({
				reason: "invalid_arguments",
				message:
					"Studio and test callbacks share a Worker. Remove --studio-only and --callbacks-only to deploy them together.",
			});
		if (!studio && onlyStudio)
			throw invalid("Set studio.hostname or SENLY_CLOUDFLARE_STUDIO_HOSTNAME.");
		if (!callbacks && onlyCallbacks)
			throw invalid(
				"Set callbacks.hostname or SENLY_TUNNEL_CLOUDFLARE_HOSTNAME.",
			);
		if (!studio && !callbacks)
			throw invalid("Configure a Studio or callback hostname in cloudflare().");
		if (callbacks && !onlyStudio && billing.mode === "live")
			throw invalid(
				"Callback relay deployment requires test mode. Live callbacks use the billing URL.",
			);
		const auth = credentials();
		const target =
			studio && !onlyCallbacks ? studioTarget(appName, studio, prod) : null;
		if (callbacks && !onlyStudio) {
			if (shared && target?.mode === "development") {
				if (!plugin.prepareCallbacks)
					throw invalid(
						"Update @senly/core to deploy Studio and callbacks together.",
					);
				target.callbacks = await plugin.prepareCallbacks(billing);
			} else if (!plugin.deployCallbacks) {
				throw invalid("Update @senly/core to deploy payment callbacks.");
			}
		}
		const deployed = target ? await deployStudio(auth, target, cwd) : null;
		if (deployed)
			output.rows([
				["Studio", deployed.url],
				["Access", prod ? "Owner sign-in" : "Local pairing"],
			]);
		let relay = null;
		if (callbacks && !onlyStudio) {
			if (shared) relay = deployed;
			else if (plugin.deployCallbacks)
				relay = await plugin.deployCallbacks(billing);
		}
		if (relay) output.rows([["Test callbacks", relay.url]]);
		return { json: { studio: deployed, callbacks: relay } };
	},
});

export default defineCommand({
	name: "cloudflare",
	summary: "Deploy Studio and payment callbacks to Cloudflare",
	group: "Set up",
	examples: [
		"npx @senly/cli cloudflare status",
		"npx @senly/cli cloudflare deploy",
	],
	commands: {
		status: { summary: status.summary, load: async () => status },
		deploy: { summary: deploy.summary, load: async () => deploy },
	},
});
