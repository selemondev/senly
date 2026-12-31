import { ApiError } from "@senly/errors";
import type { ProviderRegistry as ConfiguredRegistry } from "@senly/provider";
import type { Job, Queue } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { realClock } from "@/core/context/clock";
import {
	openCallbackIntake,
	sealCallbackIntake,
} from "@/core/payments/inbound/callback-replay";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { splits } from "@/core/plugins/builtin";
import {
	collectPluginCallbackIntake,
	collectPluginCallbackIntakePaths,
	normalizePluginCallbackIntakePath,
} from "@/core/plugins/callback-intake";
import { collectPluginGraph } from "@/core/plugins/collect";
import { linkPlugins } from "@/core/plugins/link";
import { createTunnelPlugin } from "@/core/plugins/tunnel";
import type { provisionRelay } from "@/core/plugins/tunnel/reconcile";
import { defineSenlyPlugin } from "@/core/plugins/types";
import { validatePluginGraph } from "@/core/plugins/validate";
import type { ProvidersReport } from "@/core/providers/types";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { createRuntimeEvents } from "@/core/runtime/events";
import { answerIntakeRequest } from "@/core/runtime/intake";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type {
	CallbackIntakeJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import {
	getCallbackReceivedAt,
	getCallbackSourceIp,
} from "@/core/utils/request-ip";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { partialFake } from "@/test-support/partial-fake";

const INSTANCE_SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const BASE_URL = "https://merchant.example.com/api/billing";
const TRUSTED_IP = "192.0.2.20";
const UNTRUSTED_IP = "203.0.113.77";

const createIntakeTestContext = (input: {
	plugins?: SenlyOptions["plugins"];
	paymentRegistry: ProviderRegistry;
	adapter?: DBAdapter;
	queued?: CallbackIntakeJobData[];
	rateLimit?: SenlyOptions["rateLimit"];
	logWarning?: (message: string, fields?: { action?: string }) => void;
}): PaymentContext => {
	const queued = input.queued ?? [];
	const adapter = input.adapter ?? partialFake<DBAdapter>({});
	const callbackIntakeQueue = partialFake<Queue<CallbackIntakeJobData>>({
		getWaitingCount: async () => queued.length,
		add: async (_name, data) => {
			queued.push(data);
			return partialFake({ id: `job_${queued.length}` });
		},
	});
	const ctx = partialFake<PaymentContext>({
		appName: "intake-plugin-test",
		baseURL: BASE_URL,
		version: DEFAULT_VERSION,
		secret: INSTANCE_SECRET,
		options: partialFake<SenlyOptions>({
			version: DEFAULT_VERSION,
			plugins: input.plugins,
			rateLimit: input.rateLimit ?? { enabled: false },
			trustedIpHeaders: ["x-real-ip"],
		}),
		adapter,
		internalAdapter: {
			createEvent: async (event) =>
				partialFake({ id: `evt_${Math.random()}`, type: event.type }),
			findWebhookDeliveriesByEvent: async () => [],
		},
		paymentRegistry: input.paymentRegistry,
		runtimeEvents: createRuntimeEvents(),
		internalQueues: partialFake<InternalQueues>({
			callbackIntake: callbackIntakeQueue,
		}),
		logger: {
			info: () => undefined,
			warn: () => undefined,
			error: () => undefined,
			logWarning: (message, fields) => input.logWarning?.(message, fields),
		},
	});
	if (input.plugins?.length) {
		const resolved = linkPlugins(
			ctx,
			collectPluginGraph([...input.plugins]),
			new Map(),
		);
		ctx.plugins = resolved;
		ctx.pluginNamespaces = Object.fromEntries(
			resolved.map((plugin) => [plugin.namespace, plugin.endpoints ?? {}]),
		);
	} else {
		ctx.plugins = [];
		ctx.pluginNamespaces = {};
	}
	return ctx;
};

const createLinkContext = (): PaymentContext =>
	partialFake<PaymentContext>({
		appName: "callback-intake-test",
		baseURL: BASE_URL,
		version: DEFAULT_VERSION,
		secret: INSTANCE_SECRET,
		options: partialFake<SenlyOptions>({
			version: DEFAULT_VERSION,
			rateLimit: { enabled: false },
		}),
		adapter: partialFake<DBAdapter>({}),
		internalAdapter: {},
		logger: {
			info: () => undefined,
			warn: () => undefined,
			error: () => undefined,
			logWarning: () => undefined,
		},
	});

describe("plugin callback intake manifest & validation", () => {
	it("returns empty arrays when plugins are absent or declare no callbackIntake", () => {
		const bare = defineSenlyPlugin({ id: "bare" });

		expect(collectPluginCallbackIntake(undefined)).toEqual([]);
		expect(collectPluginCallbackIntake([])).toEqual([]);
		expect(collectPluginCallbackIntake([bare])).toEqual([]);
		expect(collectPluginCallbackIntakePaths(undefined)).toEqual([]);
		expect(collectPluginCallbackIntakePaths([bare])).toEqual([]);
	});

	it("rejects an invalid sender policy while collecting plugin routes", () => {
		const plugin = defineSenlyPlugin({
			id: "callback-invalid",
			callbackIntake: [
				{
					path: "notify",
					verifyVia: "payout",
					relay: { allowedIps: ["not-an-ip"], responseBody: "{}" },
				},
			],
		});
		expect(() => collectPluginCallbackIntake([plugin])).toThrow(
			/relay policy/i,
		);
	});

	it("collects and normalizes valid plugin callbackIntake entries", () => {
		const alpha = defineSenlyPlugin({
			id: "alpha",
			callbackIntake: [
				{ path: "alpha/callbacks/result", verifyVia: "payout" },
				{ path: "alpha/callbacks/collect", verifyVia: "collect" },
			],
		});

		expect(collectPluginCallbackIntake([alpha])).toEqual([
			{
				pluginId: "alpha",
				path: "alpha/callbacks/result",
				verifyVia: "payout",
			},
			{
				pluginId: "alpha",
				path: "alpha/callbacks/collect",
				verifyVia: "collect",
			},
		]);
		expect(collectPluginCallbackIntakePaths([alpha])).toEqual([
			"alpha/callbacks/result",
			"alpha/callbacks/collect",
		]);
	});

	it.each([
		"",
		"/alpha/callbacks/result",
		"alpha/callbacks/result/",
		"alpha/callbacks/result?t=1",
		"alpha/callbacks/result#frag",
		"alpha/callbacks/ result",
		" alpha/callbacks/result",
		"alpha/callbacks/result ",
		"alpha/../result",
		"alpha/./result",
		"alpha//result",
		"alpha/%2e%2e/result",
		"alpha\\result",
		"splits:callbacks",
		"http:result",
		"alpha/%3fquery",
		"alpha/%23frag",
		"alpha/%20space",
		"alpha/%00null",
		"alpha/%3acolon",
		"alpha/%2fslash",
		"alpha/%7fdel",
		"alpha/\u0007bell",
		"alpha/%E0%A4%A",
	])("rejects invalid callbackIntake path %j", (badPath) => {
		expect(() => normalizePluginCallbackIntakePath(badPath)).toThrow();
		expect(() =>
			collectPluginCallbackIntake([
				defineSenlyPlugin({
					id: "alpha",
					callbackIntake: [{ path: badPath, verifyVia: "payout" }],
				}),
			]),
		).toThrow();
	});

	it("rejects duplicate callbackIntake paths within one plugin and across plugins", () => {
		const samePlugin = defineSenlyPlugin({
			id: "alpha",
			callbackIntake: [
				{ path: "alpha/callbacks/result", verifyVia: "payout" },
				{ path: "alpha/callbacks/result", verifyVia: "collect" },
			],
		});
		expect(() => collectPluginCallbackIntake([samePlugin])).toThrow(
			/Duplicate callbackIntake path/,
		);

		const one = defineSenlyPlugin({
			id: "alpha",
			callbackIntake: [{ path: "shared/callback", verifyVia: "payout" }],
		});
		const two = defineSenlyPlugin({
			id: "beta",
			callbackIntake: [{ path: "shared/callback", verifyVia: "collect" }],
		});
		expect(() => collectPluginCallbackIntake([one, two])).toThrow(
			/already belongs to plugin 'alpha'/,
		);
	});

	it("validates Core callback path collisions and cross-plugin collisions in validatePluginGraph", () => {
		const corePaths = new Set(["provider/event"]);
		const valid = defineSenlyPlugin({
			id: "valid",
			callbackIntake: [{ path: "valid/callbacks/result", verifyVia: "payout" }],
		});
		expect(() =>
			validatePluginGraph(collectPluginGraph([valid]), new Set(), corePaths),
		).not.toThrow();

		const collidingWithCore = defineSenlyPlugin({
			id: "hijack",
			callbackIntake: [{ path: "provider/event", verifyVia: "collect" }],
		});
		const dupA = defineSenlyPlugin({
			id: "dup-a",
			callbackIntake: [{ path: "shared/hook", verifyVia: "payout" }],
		});
		const dupB = defineSenlyPlugin({
			id: "dup-b",
			callbackIntake: [{ path: "shared/hook", verifyVia: "payout" }],
		});
		const badSyntax = defineSenlyPlugin({
			id: "bad-syntax",
			callbackIntake: [{ path: "/leading/slash", verifyVia: "payout" }],
		});

		let message = "";
		try {
			validatePluginGraph(
				collectPluginGraph([collidingWithCore, dupA, dupB, badSyntax]),
				new Set(),
				corePaths,
			);
		} catch (error) {
			message = error instanceof Error ? error.message : String(error);
		}

		expect(message).toContain("conflicts with a core callback path");
		expect(message).toContain("already belongs to plugin 'dup-a'");
		expect(message).toContain("Invalid plugin callback intake path");
	});

	it("accepts a matching public HTTP POST endpoint in linkPlugins and rejects missing, GET, or non-public endpoints", () => {
		const validPlugin = defineSenlyPlugin({
			id: "hooks-ok",
			callbackIntake: [{ path: "hooks-ok/callback", verifyVia: "payout" }],
			endpoints: () => ({
				callback: createPaymentEndpoint(
					"/hooks-ok/callback",
					{
						method: "POST",
						metadata: { scope: "http", public: true },
					},
					async () => ({ ok: true }),
				),
			}),
		});
		expect(() =>
			linkPlugins(
				createLinkContext(),
				collectPluginGraph([validPlugin]),
				new Map(),
			),
		).not.toThrow();

		const missingEndpoints = defineSenlyPlugin({
			id: "no-endpoints",
			callbackIntake: [{ path: "no-endpoints/cb", verifyVia: "payout" }],
		});
		expect(() =>
			linkPlugins(
				createLinkContext(),
				collectPluginGraph([missingEndpoints]),
				new Map(),
			),
		).toThrow(/scope: 'http', public: true/);

		const wrongMethod = defineSenlyPlugin({
			id: "get-only",
			callbackIntake: [{ path: "get-only/cb", verifyVia: "payout" }],
			endpoints: () => ({
				cb: createPaymentEndpoint(
					"/get-only/cb",
					{
						method: "GET",
						metadata: { scope: "http", public: true },
					},
					async () => ({ ok: true }),
				),
			}),
		});
		expect(() =>
			linkPlugins(
				createLinkContext(),
				collectPluginGraph([wrongMethod]),
				new Map(),
			),
		).toThrow(/POST endpoint/);

		const nonPublicHttp = defineSenlyPlugin({
			id: "private-http",
			callbackIntake: [{ path: "private-http/cb", verifyVia: "payout" }],
			endpoints: () => ({
				cb: createPaymentEndpoint(
					"/private-http/cb",
					{
						method: "POST",
						metadata: { scope: "http", public: false },
					},
					async () => ({ ok: true }),
				),
			}),
		});
		expect(() =>
			linkPlugins(
				createLinkContext(),
				collectPluginGraph([nonPublicHttp]),
				new Map(),
			),
		).toThrow(/public: true/);

		const rpcPublic = defineSenlyPlugin({
			id: "rpc-public",
			callbackIntake: [{ path: "rpc-public/cb", verifyVia: "payout" }],
			endpoints: () => ({
				cb: createPaymentEndpoint(
					"/rpc-public/cb",
					{
						method: "POST",
						metadata: { scope: "rpc", public: true },
					},
					async () => ({ ok: true }),
				),
			}),
		});
		expect(() =>
			linkPlugins(
				createLinkContext(),
				collectPluginGraph([rpcPublic]),
				new Map(),
			),
		).toThrow(/scope: 'http', public: true/);

		const serverPublic = defineSenlyPlugin({
			id: "server-public",
			callbackIntake: [{ path: "server-public/cb", verifyVia: "payout" }],
			endpoints: () => ({
				cb: createPaymentEndpoint(
					"/server-public/cb",
					{
						method: "POST",
						metadata: { scope: "server", public: true },
					},
					async () => ({ ok: true }),
				),
			}),
		});
		expect(() =>
			linkPlugins(
				createLinkContext(),
				collectPluginGraph([serverPublic]),
				new Map(),
			),
		).toThrow(/scope: 'http', public: true/);
	});

	it("validates splits() plugin callbackIntake against validatePluginGraph and linkPlugins", () => {
		const plugin = splits();
		const corePaths = new Set(["provider/event"]);

		expect(collectPluginCallbackIntakePaths([plugin])).toEqual([
			"splits/callbacks/mobile-money/result",
			"splits/callbacks/mobile-money/timeout",
		]);
		expect(() =>
			validatePluginGraph(collectPluginGraph([plugin]), new Set(), corePaths),
		).not.toThrow();
		expect(() =>
			linkPlugins(createLinkContext(), collectPluginGraph([plugin]), new Map()),
		).not.toThrow();
	});
});

describe("plugin callback intake and replay", () => {
	const path = "example/callback";
	const relay = { allowedIps: [TRUSTED_IP], responseBody: '{"queued":true}' };
	const plugin = (
		handle: (request?: Request) => Promise<{ ok: true }>,
		verifyVia: "collect" | "payout" = "collect",
	) =>
		defineSenlyPlugin({
			id: "example",
			callbackIntake: [{ path, verifyVia, relay }],
			endpoints: () => ({
				callback: createPaymentEndpoint(
					"/" + path,
					{ method: "POST", metadata: { scope: "http", public: true } },
					async ({ request }) => handle(request),
				),
			}),
		});
	const paymentRegistry = new ProviderRegistry(
		partialFake<ProvidersReport>({
			providers: [
				{
					key: "shop",
					status: "active",
					networks: [{ state: "active", ports: ["collect"] }],
				},
			],
		}),
		{},
		partialFake<ConfiguredRegistry>({
			payments: {},
			sources: [{ registration: "shop" }],
			payoutSources: [],
		}),
	);
	const request = (ip = TRUSTED_IP, body = "{}") =>
		new Request(`${BASE_URL}/${path}?t=a%2Bb&ignored=1`, {
			method: "POST",
			headers: {
				"x-real-ip": ip,
				"content-type": "application/json",
				"user-agent": "events/2",
			},
			body,
		});
	afterEach(() => vi.restoreAllMocks());

	it("replays a sealed plugin delivery with its original IP, arrival time and exact token", async () => {
		const queued: CallbackIntakeJobData[] = [];
		const arrived = new Date("2026-12-01T12:00:00Z");
		const clock = vi.spyOn(realClock, "now").mockReturnValue(arrived);
		const seen = vi.fn();
		const ctx = createIntakeTestContext({
			paymentRegistry,
			queued,
			plugins: [
				plugin(async (request) => {
					seen(
						getCallbackSourceIp(request),
						getCallbackReceivedAt(request),
						request?.url,
					);
					return { ok: true };
				}),
			],
		});
		expect(
			(await answerIntakeRequest(ctx, request(UNTRUSTED_IP)))?.status,
		).toBe(403);
		expect(queued).toHaveLength(0);
		const accepted = await answerIntakeRequest(ctx, request());
		expect(accepted?.status).toBe(200);
		expect(await accepted?.json()).toEqual({ queued: true });
		expect(queued).toHaveLength(1);
		const data = queued[0]!;
		expect(
			openCallbackIntake(data.sealed, INSTANCE_SECRET, [path]),
		).toMatchObject({
			path: path + "?t=a%2Bb",
			body: "{}",
			source_ip: TRUSTED_IP,
			received_at: arrived.getTime(),
			headers: { "content-type": "application/json", "user-agent": "events/2" },
		});
		clock.mockReturnValue(new Date("2026-12-02T12:00:00Z"));
		expect(
			await replayCallbackIntake(ctx)(
				partialFake<Job<CallbackIntakeJobData>>({ id: "job", data }),
			),
		).toEqual({ status: 200 });
		expect(seen).toHaveBeenCalledWith(
			TRUSTED_IP,
			arrived,
			BASE_URL + "/" + path + "?t=a%2Bb",
		);
	});

	it("refuses missing ports, undeclared policies, oversized bodies and full queues without storing them", async () => {
		const queued: CallbackIntakeJobData[] = [];
		const registered = plugin(async () => ({ ok: true }));
		for (const item of [
			plugin(async () => ({ ok: true }), "payout"),
			{
				...registered,
				callbackIntake: [{ path, verifyVia: "collect" as const }],
			},
		]) {
			const ctx = createIntakeTestContext({
				paymentRegistry,
				queued,
				plugins: [item],
			});
			expect((await answerIntakeRequest(ctx, request()))?.status).toBe(503);
		}
		const ctx = createIntakeTestContext({
			paymentRegistry,
			queued,
			plugins: [registered],
		});
		expect(
			(await answerIntakeRequest(ctx, request(TRUSTED_IP, "x".repeat(65_537))))
				?.status,
		).toBe(413);
		const full = await answerIntakeRequest(ctx, request(), {
			maxWaitingJobs: 0,
		});
		expect(full?.status).toBe(503);
		expect(full?.headers.get("retry-after")).toBe("30");
		expect(queued).toHaveLength(0);
	});

	it.each([400, 429, 503] as const)(
		"uses the replay endpoint status %i to decide whether to retry",
		async (status) => {
			const queued: CallbackIntakeJobData[] = [];
			const ctx = createIntakeTestContext({
				paymentRegistry,
				queued,
				plugins: [
					plugin(async () => {
						throw new ApiError(
							"Rejected",
							"CALLBACK_SOURCE_IP_FORBIDDEN",
							status,
						);
					}),
				],
			});
			await answerIntakeRequest(ctx, request());
			const result = await replayCallbackIntake(ctx)(
				partialFake<Job<CallbackIntakeJobData>>({
					id: "job",
					data: queued[0]!,
				}),
			).catch((error) => error);
			expect(result).toBeInstanceOf(Error);
			expect(result.message).toContain(String(status));
			expect(isUnrecoverableError(result)).toBe(status === 400);
		},
	);
});

describe("tunnel relay dynamic callback paths", () => {
	it("queues only plugin routes that opt into an IP policy", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID", "acct1");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_TOKEN", "tok");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", "pay.myapp.dev");

		try {
			const provision = vi.fn<typeof provisionRelay>(async () => {
				throw new Error("stop-after-provision-call");
			});
			const plugin = createTunnelPlugin({ provision });
			const makeTunnelCtx = (plugins: SenlyOptions["plugins"]) =>
				partialFake<PaymentContext["plugins"][number]["pluginContext"]>({
					pluginId: "tunnel",
					namespace: "tunnel",
					appName: "test-app",
					baseURL: "http://localhost:3000/api/senly",
					version: DEFAULT_VERSION,
					options: partialFake<SenlyOptions>({
						plugins,
					}),
					runtimeEvents: createRuntimeEvents(),
					logger: {
						set: () => undefined,
						info: () => undefined,
						warn: () => undefined,
						error: () => undefined,
						debug: () => undefined,
					},
				});

			const relay = {
				allowedIps: ["192.0.2.4"],
				responseBody: '{"received":true}',
			};
			const intake = defineSenlyPlugin({
				id: "example",
				callbackIntake: [
					{ path: "example/direct", verifyVia: "payout" },
					{ path: "example/events", verifyVia: "collect", relay },
				],
			});
			await plugin.init?.(makeTunnelCtx([intake]));
			expect(provision).toHaveBeenCalledWith(
				expect.objectContaining({
					callbacks: [
						{
							path: "/api/senly/example/direct",
							kind: "event",
							relay: { delivery: "forward", label: "plugin" },
						},
						{
							path: "/api/senly/example/events",
							kind: "event",
							relay: { delivery: "queue", label: "plugin", ...relay },
						},
					],
				}),
			);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
