import { createHash, hkdfSync } from "node:crypto";

import { resolveCallbackRelay } from "@senly/provider";
import { ENV, isDevelopment } from "@senly/std-env";
import * as z from "zod";

import { normalizePluginCallbackIntakePath } from "@/core/plugins/callback-intake";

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
import { tunnelHostname } from "./tunnel-url";
import { callbackKey, type RelayCallback } from "./worker/protocol";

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
	const accountId = ENV.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID;
	const apiToken = ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN;
	const configuredHost = ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME;
	const required = [
		["SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID", accountId],
		["SENLY_TUNNEL_CLOUDFLARE_TOKEN", apiToken],
		["SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", configuredHost],
	] as const;
	const missing = required.filter(([, value]) => !value);

	if (missing.length > 0 || !accountId || !apiToken || !configuredHost) {
		throw new Error(
			`Tunnel plugin is enabled but missing environment variables: ${missing
				.map(([name]) => name)
				.join(", ")}`,
		);
	}

	const hostname = tunnelHostname();
	return {
		accountId,
		apiToken,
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

const relayPolicies = (input: readonly RelayCallback[]): RelayCallback[] => {
	const seen = new Set<string>();
	return input.map(({ path, kind, relay }) => {
		z.string().startsWith("/").parse(path);
		z.enum(["event", "validation", "return"]).parse(kind);
		normalizePluginCallbackIntakePath(path.slice(1));
		const callback = { path, kind, relay: resolveCallbackRelay(kind, relay) };
		const key = callbackKey(callback);
		if (seen.has(key))
			throw new Error(`Duplicate relay callback route '${key}'.`);
		seen.add(key);
		return callback;
	});
};

export const relayHash = (input: {
	source: string;
	callbacks: readonly RelayCallback[];
	expose?: "callbacks" | "app";
	key: string;
}): string =>
	createHash("sha256")
		.update(
			JSON.stringify([
				input.source,
				input.callbacks,
				input.expose ?? "callbacks",
				createHash("sha256").update(input.key).digest("hex"),
				RELAY_COMPATIBILITY,
			]),
		)
		.digest("hex");

export const provisionRelay = async (input: {
	config: TunnelConfig;
	callbacks: readonly RelayCallback[];
	expose?: "callbacks" | "app";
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
	const callbacks = relayPolicies(input.callbacks);
	const expose = z
		.enum(["callbacks", "app"])
		.default("callbacks")
		.parse(input.expose);
	const hash = relayHash({ source, callbacks, key, expose });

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
					name: "CALLBACKS",
					text: JSON.stringify(callbacks),
				},
				{ type: "plain_text", name: "EXPOSE", text: expose },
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
