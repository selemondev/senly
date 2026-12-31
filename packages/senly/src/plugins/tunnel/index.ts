import { createTunnelTracker } from "@senly/machines/tunnel/tunnel.machine";
import { createProviderRegistry } from "@senly/provider";
import { trimTrailing } from "@senly/shared";
import { getEnvVar, isStudioRun } from "@senly/std-env";

import { createPaymentEndpoint } from "@/core/api";
import { collectPluginCallbackIntake } from "@/core/plugins/callback-intake";
import {
	defineSenlyPlugin,
	type SenlyPluginContext,
} from "@/core/plugins/types";
import {
	captureProviders,
	runtimePaymentProviders,
} from "@/core/providers/configured";
import type { SenlyOptions } from "@/core/types/init";
import { getBaseURL } from "@/core/utils/url";

import { startRelay } from "./client";
import { runningRelays } from "./connectors";
import { createTunnelEventsEndpoint } from "./events";
import { reportRelayNotice } from "./notices";
import {
	provisionRelay,
	relayPolicies,
	relayTarget,
	resolveTunnelConfig,
	sharedRelayTarget,
	tunnelPluginEnabled,
} from "./reconcile";
import {
	type CloudflarePluginOptions,
	cloudflareSettings,
	providerCallbackBase,
} from "./tunnel-url";
import type { RelayCallback } from "./worker/protocol";

export type { TunnelPermissionCheck } from "./cloudflare";
export { checkTunnelPermission } from "./cloudflare";

export type { CloudflarePluginOptions } from "./tunnel-url";

export type CloudflarePlugin = ReturnType<typeof cloudflare>;

export type TunnelPluginDependencies = {
	provision: typeof provisionRelay;
	start?: typeof startRelay;
};

const needsTunnel = (ctx: SenlyPluginContext) =>
	ctx.providerCallbacks?.some((callback) => callback.mode === "test");

type DeploymentOptions = Pick<
	SenlyOptions,
	| "baseURL"
	| "basePath"
	| "appName"
	| "plugins"
	| "providers"
	| "mode"
	| "testClocks"
>;

const relayCallbacks = (
	ctx: Pick<SenlyPluginContext, "baseURL" | "providerCallbacks"> & {
		options: Pick<SenlyOptions, "plugins">;
	},
	hostname: string,
): RelayCallback[] => {
	const prefix = trimTrailing(new URL(ctx.baseURL).pathname, "/") + "/";
	const callbacks: RelayCallback[] = [];
	for (const callback of ctx.providerCallbacks ?? []) {
		if (callback.mode !== "test") continue;
		const target = new URL(callback.url);
		if (
			target.origin !== "https://" + hostname ||
			!target.pathname.startsWith(prefix) ||
			target.username ||
			target.password ||
			target.search ||
			target.hash
		)
			throw new Error(
				"The tunnel configuration changed during startup. Restart the app.",
			);
		callbacks.push({
			path: target.pathname,
			kind: callback.kind,
			relay: callback.relay,
		});
	}
	for (const { path, relay } of collectPluginCallbackIntake(
		ctx.options.plugins,
	)) {
		callbacks.push({
			path: prefix + path,
			kind: "event",
			relay: relay
				? { delivery: "queue", label: "plugin", ...relay }
				: { delivery: "forward", label: "plugin" },
		});
	}
	return callbacks;
};

export const createTunnelPlugin = (
	{ provision, start = startRelay }: TunnelPluginDependencies,
	options: CloudflarePluginOptions = {},
) => {
	const tunnel = createTunnelTracker();
	const cloudflare = cloudflareSettings(options);
	const hostname = cloudflare.callbacks?.hostname;
	const shared =
		hostname !== undefined && hostname === cloudflare.studio?.hostname;
	const deploy = (appName: string, callbacks: readonly RelayCallback[]) =>
		provision({
			config: resolveTunnelConfig(appName, hostname),
			callbacks,
		});

	const statusEndpoint = () =>
		createPaymentEndpoint(
			"/tunnel/status",
			{
				method: "GET",
				operationId: "retrieveTunnelStatus",
				metadata: {
					public: true,
					openapi: {
						description:
							"Dev-only: current state of the Cloudflare Worker relay for registered payment callbacks. A connected status holds the public URL, the Worker name and the hostname.",
						responses: {
							"200": {
								description: "Tunnel status",
							},
						},
					},
				},
			},
			async (ctx) => ctx.json(tunnel.status()),
		);

	const connect = async (ctx: SenlyPluginContext) => {
		if (!URL.canParse(ctx.baseURL)) {
			throw new Error(
				"Tunnel plugin needs the app's local URL to forward requests to. Set SENLY_URL or baseURL in createSenly, such as http://localhost:3000.",
			);
		}
		const { origin } = new URL(ctx.baseURL);
		const target = shared
			? sharedRelayTarget(ctx.appName, hostname)
			: relayTarget(ctx.appName, hostname);
		const callbacks = relayCallbacks(ctx, target.hostname);
		const provisioned = target.relayKey
			? {
					...target,
					relayKey: target.relayKey,
					url: `https://${target.hostname}`,
					uploaded: false,
					record: "unchanged",
				}
			: await deploy(ctx.appName, callbacks);
		if (provisioned.uploaded) {
			ctx.logger.info(
				`Uploaded the relay Worker ${provisioned.workerName} to Cloudflare.`,
			);
		}
		if (provisioned.record === "migrated") {
			ctx.logger.info(
				`Moved ${provisioned.hostname} from the old Cloudflare tunnel to the relay Worker.`,
			);
		}

		const connection = {
			url: provisioned.url,
			workerName: provisioned.workerName,
			hostname: provisioned.hostname,
		};
		const relays = runningRelays();
		const previous = relays.get(provisioned.workerName);
		const relay = start({
			url: provisioned.url,
			key: provisioned.relayKey,
			origin,
			callbacks,
			logger: ctx.logger,
			onDisconnected: (retryInMs) => {
				tunnel.send({ type: "DISCONNECTED" });
				ctx.runtimeEvents.emit({
					type: "tunnel.disconnected",
					data: { url: provisioned.url, retryInMs },
				});
			},
			onConnected: () => {
				tunnel.send({ type: "CONNECTED", connection });
				ctx.runtimeEvents.emit({
					type: "tunnel.connected",
					data: { url: provisioned.url },
				});
				ctx.logger.info(`Tunnel connected: ${provisioned.url}`);
			},
			onFailed: (message) => tunnel.send({ type: "FAILED", message }),
			onNotice: (notice) => {
				const report = reportRelayNotice(notice);
				ctx.logger[report.level](report.message);
				ctx.runtimeEvents.emit({
					type: report.type,
					data: report.data,
					timestamp: report.timestamp,
				});
			},
		});
		relays.set(provisioned.workerName, relay);
		await previous?.stop();

		try {
			if ((await relay.ready) === "stopped")
				throw new Error(
					"Tunnel connection stopped before it connected: a newer start of the app replaced it.",
				);
		} catch (error) {
			if (needsTunnel(ctx)) {
				if (relays.get(provisioned.workerName) === relay)
					relays.delete(provisioned.workerName);
				await relay.stop();
			}
			throw error;
		}
	};

	const prepareCallbacks = async (options: DeploymentOptions) => {
		if (!hostname)
			throw new Error(
				"Configure a separate callback hostname before deploying payment callbacks.",
			);
		if (!tunnelPluginEnabled() || options.mode === "live")
			throw new Error(
				"Deploy test callbacks only in development. Live callbacks use the configured billing URL.",
			);
		const local = getBaseURL(options.baseURL, options.basePath);
		if (!local)
			throw new Error(
				"Set SENLY_URL or baseURL before deploying payment callbacks.",
			);
		const input = captureProviders(options);
		const baseURL = providerCallbackBase(local, input.mode, options.plugins);
		if (new URL(baseURL).origin !== "https://" + hostname)
			throw new Error(
				"Use the Cloudflare plugin in the billing configuration being deployed.",
			);
		const registry = await createProviderRegistry({
			providers: runtimePaymentProviders(input),
			mode: input.mode,
			baseURL,
		});
		let callbacks: RelayCallback[];
		try {
			callbacks = relayCallbacks(
				{
					baseURL,
					options,
					providerCallbacks: registry.callbacks.map(
						({ registration, url, type, relay }) => ({
							providerId: registration,
							url,
							kind: type,
							relay,
							mode: input.mode,
						}),
					),
				},
				hostname,
			);
		} finally {
			await registry.shutdown();
		}
		return shared ? relayPolicies(callbacks) : callbacks;
	};

	return defineSenlyPlugin({
		id: "tunnel",
		cloudflare,
		prepareCallbacks,
		async deployCallbacks(options: DeploymentOptions) {
			if (shared)
				throw new Error(
					"Deploy Studio and callbacks together with npx @senly/cli cloudflare deploy.",
				);
			const callbacks = await prepareCallbacks(options);
			const { url, workerName, uploaded } = await deploy(
				options.appName || "Senly",
				callbacks,
			);
			return { url, workerName, uploaded };
		},
		endpoints: () => ({
			status: statusEndpoint(),
			events: createTunnelEventsEndpoint(() => {
				const status = tunnel.status();
				return status.state === "connected" ? status.url : undefined;
			}),
		}),
		init: async (ctx) => {
			if (!tunnelPluginEnabled()) {
				ctx.logger.info(
					"Tunnel plugin disabled outside development. Payment callbacks use the configured public URL.",
				);
				return;
			}
			if (isStudioRun() || getEnvVar("SENLY_INTROSPECT") === "1") {
				return;
			}
			if (
				(cloudflare.studio && !hostname) ||
				(shared && ctx.options.mode === "live")
			)
				return;

			tunnel.send({ type: "START" });
			try {
				await connect(ctx);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				tunnel.send({ type: "FAILED", message });
				const warning = `The development tunnel did not start. ${message}`;
				if (needsTunnel(ctx)) throw new Error(warning, { cause: error });
				ctx.logger.warn(warning);
			}
		},
	});
};

/** Hosts Studio and receives registered test callbacks on your Cloudflare domain. */
export const cloudflare = (options: CloudflarePluginOptions = {}) =>
	createTunnelPlugin({ provision: provisionRelay }, options);
