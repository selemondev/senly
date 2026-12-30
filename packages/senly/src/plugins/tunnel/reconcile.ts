import { createHash, hkdfSync } from "node:crypto";

import { resolveCallbackRelay } from "@senly/provider";
import { ENV, getEnvVar, isDevelopment } from "@senly/std-env";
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
	relayKey?: string;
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

function callbackRelayKey() {
	const relayKey = getEnvVar("SENLY_TUNNEL_CLOUDFLARE_RELAY_KEY");
	if (
		relayKey !== undefined &&
		(relayKey.length !== 43 ||
			Buffer.from(relayKey, "base64url").toString("base64url") !== relayKey)
	)
		throw new Error(
			"Set SENLY_TUNNEL_CLOUDFLARE_RELAY_KEY to 32 random bytes encoded as base64url.",
		);
	if (relayKey && relayKey === getEnvVar("SENLY_CLOUDFLARE_STUDIO_RELAY_KEY"))
		throw new Error(
			"Studio and payment callbacks require different relay keys.",
		);
	return relayKey;
}

export const relayTarget = (appName: string, host?: string) => {
	const hostname = tunnelHostname(host);
	const override = ENV.SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME;
	if (override !== undefined && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(override))
		throw new Error(
			"Set SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME to a valid Worker name of at most 63 characters.",
		);
	const relayKey = callbackRelayKey();
	return {
		hostname,
		workerName: override ?? defaultWorkerName(appName, hostname),
		tunnelName: override ?? `senly-${slugifyAppName(appName)}`,
		...(relayKey && { relayKey }),
	};
};

export const resolveTunnelConfig = (
	appName: string,
	host?: string,
): TunnelConfig => {
	const accountId = ENV.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID;
	const apiToken = ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN;
	const configuredHost = host ?? ENV.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME;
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

	return {
		accountId,
		apiToken,
		...relayTarget(appName, configuredHost),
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

export const studioWorkerName = (hostname: string) =>
	"senly-studio-" +
	createHash("sha256").update(hostname).digest("hex").slice(0, 20);

export function sharedRelayTarget(
	appName: string,
	hostname: string,
	token = ENV.SENLY_TUNNEL_CLOUDFLARE_TOKEN,
) {
	const secret = callbackRelayKey() ?? token?.trim();
	if (!secret)
		throw new Error(
			"Set SENLY_TUNNEL_CLOUDFLARE_TOKEN or supply the callback relay key used for deployment.",
		);
	const relayKey = Buffer.from(
		hkdfSync(
			"sha256",
			secret,
			"senly:shared-callbacks:v1",
			createHash("sha256")
				.update(JSON.stringify([hostname, appName]))
				.digest(),
			32,
		),
	).toString("base64url");
	return { hostname, workerName: studioWorkerName(hostname), relayKey };
}

export function deriveStudioRelayKey(input: {
	hostname: string;
	owner: string;
	appName: string;
	key: string;
}): string {
	const key = Buffer.from(input.key, "base64url");
	if (key.byteLength !== 32 || key.toString("base64url") !== input.key)
		throw new TypeError(
			"The Studio relay key must contain 32 random bytes encoded as base64url.",
		);
	const context = JSON.stringify([
		input.hostname.toLowerCase(),
		input.owner.trim().toLowerCase(),
		input.appName,
	]);
	const info = createHash("sha256").update(context).digest();
	return Buffer.from(
		hkdfSync("sha256", key, "senly:studio-relay:v1", info, 32),
	).toString("base64url");
}

export const relayPolicies = (
	input: readonly RelayCallback[],
): RelayCallback[] => {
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
	hostname: string;
	key: string;
}): string =>
	createHash("sha256")
		.update(
			JSON.stringify([
				input.source,
				input.callbacks,
				input.hostname,
				createHash("sha256").update(input.key).digest("hex"),
				RELAY_COMPATIBILITY,
			]),
		)
		.digest("hex");

export const provisionRelay = async (input: {
	config: TunnelConfig;
	callbacks: readonly RelayCallback[];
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
	const key = config.relayKey ?? deriveRelayKey(config.apiToken);
	const callbacks = relayPolicies(input.callbacks);
	const hash = relayHash({ source, callbacks, key, hostname: config.hostname });

	await client.assertScriptsWritable();
	const zone = await client.findZone(config.hostname);

	const uploaded =
		(await client.getRelayHash(config.workerName, config.hostname)) !== hash;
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
				{ type: "plain_text", name: "EXPOSE", text: "callbacks" },
				{ type: "plain_text", name: RELAY_HASH_BINDING, text: hash },
				{
					type: "plain_text",
					name: "SENLY_RELAY_HOSTNAME",
					text: config.hostname,
				},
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
