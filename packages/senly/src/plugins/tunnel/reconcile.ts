import { createHash, hkdfSync } from "node:crypto";

import { ENV, isDevelopment } from "@senly/std-env";

import { DARAJA_CALLBACK_PATHS } from "@/core/providers/daraja/callback-paths";
import { DARAJA_CALLBACK_IPS } from "@/core/providers/daraja/utils";

import type {
	CloudflareClient,
	OriginlessRecordOutcome,
	RouteOutcome,
} from "./cloudflare";
import {
	createCloudflareClient,
	RELAY_COMPATIBILITY,
	RELAY_HASH_BINDING,
} from "./cloudflare";
import { RELAY_WORKER_SOURCE } from "./relay-worker.generated";

const SCRIPT_NAME_LIMIT = 63;

export type TunnelConfig = {
	accountId: string;
	apiToken: string;
	hostname: string;
	workerName: string;
	tunnelName: string;
};

export type RelayProvisionResult = {
	url: string;
	hostname: string;
	workerName: string;
	relayKey: string;
	uploaded: boolean;
	record: OriginlessRecordOutcome;
	route: RouteOutcome;
};

export const slugifyAppName = (appName: string): string =>
	appName
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "") || "app";

const defaultWorkerName = (appName: string, hostname: string): string => {
	const full = `senly-${slugifyAppName(appName)}-${slugifyAppName(hostname)}`;
	if (full.length <= SCRIPT_NAME_LIMIT) return full;
	const digest = createHash("sha256").update(full).digest("hex").slice(0, 8);
	return `${full.slice(0, SCRIPT_NAME_LIMIT - 9).replace(/-+$/, "")}-${digest}`;
};

export const resolveTunnelConfig = (appName: string): TunnelConfig => {
	const required = [
		[
			"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
			ENV.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID,
		],
		["SENLY_TUNNEL_CLOUDFLARE_TOKEN", ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN],
		["SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME],
	] as const;
	const missing = required.filter(([, value]) => !value);

	if (missing.length > 0) {
		throw new Error(
			`Tunnel plugin is enabled but missing environment variables: ${missing
				.map(([name]) => name)
				.join(", ")}`,
		);
	}

	const hostname = ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME as string;
	return {
		accountId: ENV.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID as string,
		apiToken: ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN as string,
		hostname,
		workerName: (
			ENV.SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME ??
			defaultWorkerName(appName, hostname)
		).slice(0, SCRIPT_NAME_LIMIT),
		tunnelName:
			ENV.SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME ??
			`senly-${slugifyAppName(appName)}`,
	};
};

export const deriveRelayKey = (apiToken: string): string =>
	Buffer.from(
		hkdfSync(
			"sha256",
			Buffer.from(apiToken, "utf8"),
			Buffer.from("senly:tunnel-relay:v1", "utf8"),
			Buffer.from("senly:tunnel-relay", "utf8"),
			32,
		),
	).toString("base64url");

export const relayCallbackPaths = (basePath: string): string[] => {
	const prefix = basePath.replace(/\/+$/, "");
	return DARAJA_CALLBACK_PATHS.map((path) => `${prefix}/${path}`);
};

export const relayHash = (input: {
	source: string;
	callbackPaths: string[];
	allowedIps: string[];
	key: string;
}): string =>
	createHash("sha256")
		.update(
			JSON.stringify([
				input.source,
				input.callbackPaths,
				input.allowedIps,
				createHash("sha256").update(input.key).digest("hex"),
				RELAY_COMPATIBILITY,
			]),
		)
		.digest("hex");

export const provisionRelay = async (input: {
	config: TunnelConfig;
	basePath: string;
	extraAllowedIps?: readonly string[];
	client?: CloudflareClient;
	source?: string;
}): Promise<RelayProvisionResult> => {
	const { config } = input;
	const client =
		input.client ??
		createCloudflareClient({
			accountId: config.accountId,
			apiToken: config.apiToken,
		});
	const source = input.source ?? RELAY_WORKER_SOURCE;
	const key = deriveRelayKey(config.apiToken);
	const callbackPaths = relayCallbackPaths(input.basePath);
	const allowedIps = [
		...new Set([...DARAJA_CALLBACK_IPS, ...(input.extraAllowedIps ?? [])]),
	];
	const hash = relayHash({ source, callbackPaths, allowedIps, key });

	await client.assertScriptsWritable();
	const zone = await client.findZone(config.hostname);

	const uploaded = (await client.getRelayHash(config.workerName)) !== hash;
	if (uploaded) {
		await client.uploadRelay({
			scriptName: config.workerName,
			source,
			hash,
			bindings: [
				{
					type: "durable_object_namespace",
					name: "RELAY",
					class_name: RELAY_COMPATIBILITY.durableObjectClass,
				},
				{
					type: "plain_text",
					name: "CALLBACK_PATHS",
					text: JSON.stringify(callbackPaths),
				},
				{
					type: "plain_text",
					name: "ALLOWED_IPS",
					text: JSON.stringify(allowedIps),
				},
				{ type: "plain_text", name: RELAY_HASH_BINDING, text: hash },
				{ type: "secret_text", name: "RELAY_KEY", text: key },
			],
		});
	}

	const record = await client.ensureOriginlessRecord({
		zoneId: zone.id,
		hostname: config.hostname,
		tunnelName: config.tunnelName,
	});
	const route = await client.ensureRoute({
		zoneId: zone.id,
		pattern: `${config.hostname}/*`,
		scriptName: config.workerName,
	});

	return {
		url: `https://${config.hostname}`,
		hostname: config.hostname,
		workerName: config.workerName,
		relayKey: key,
		uploaded,
		record,
		route,
	};
};

export const tunnelPluginEnabled = (): boolean => isDevelopment();
