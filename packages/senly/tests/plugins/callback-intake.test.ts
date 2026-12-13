import { ApiError } from "@senly/errors";
import type { Job, Queue } from "bullmq";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { createPaymentEndpoint } from "@/core/api";
import { realClock } from "@/core/context/clock";
import { init as initContext } from "@/core/context/init";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { splits } from "@/core/plugins/builtin";
import {
	collectPluginCallbackIntake,
	collectPluginCallbackIntakePaths,
	normalizePluginCallbackIntakePath,
} from "@/core/plugins/callback-intake";
import { collectPluginGraph } from "@/core/plugins/collect";
import { linkPlugins } from "@/core/plugins/link";
import {
	appendLedgerEntry,
	createRecipient,
	createSplitPayoutRow,
	findSplitPayoutById,
} from "@/core/plugins/splits/store";
import {
	SPLIT_MOBILE_MONEY_RESULT_PATH,
	SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
} from "@/core/plugins/splits/transport";
import { createTunnelPlugin } from "@/core/plugins/tunnel";
import type {
	CloudflareClient,
	RelayUpload,
} from "@/core/plugins/tunnel/cloudflare";
import {
	provisionRelay,
	relayCallbackPaths,
	relayHash,
} from "@/core/plugins/tunnel/reconcile";
import { defineSenlyPlugin } from "@/core/plugins/types";
import { validatePluginGraph } from "@/core/plugins/validate";
import "@/core/providers/daraja";
import { DARAJA_CALLBACK_PATHS } from "@/core/providers/daraja/callback-paths";
import {
	openCallbackIntake,
	sealCallbackIntake,
} from "@/core/providers/daraja/callback-replay";
import { signCallbackToken } from "@/core/providers/daraja/callback-token";
import {
	installDarajaSettings,
	parseDarajaSettings,
} from "@/core/providers/daraja/settings";
import { isUnrecoverableError } from "@/core/queue/bullmq";
import { replayCallbackIntake } from "@/core/queue/workers/callback-intake";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRuntimeEvents } from "@/core/runtime/events";
import { closeRunningSenly } from "@/core/runtime/instance";
import { answerIntakeRequest } from "@/core/runtime/intake";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type {
	CallbackIntakeJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import type { JsonValue } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestDarajaAdapter,
	createTestInactiveDarajaAdapter,
	TEST_DARAJA_COLLECT_ONLY_SETTINGS,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const INSTANCE_SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const CALLBACK_TOKEN_SECRET =
	"b2c4e6f8a0c2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d0e2f4";
const BASE_URL = "https://merchant.example.com/api/billing";
const TRUSTED_IP = "196.201.214.200";
const UNTRUSTED_IP = "203.0.113.77";

type TestCell = JsonValue | Date | undefined;
type TestRow = Record<string, TestCell>;

const stringSchema = z.string();
const numberOrBooleanSchema = z.union([z.number(), z.boolean()]);

const comparableValue = (
	value: TestCell | Where["value"],
): number | string | boolean | null => {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.getTime();
	const parsedString = stringSchema.safeParse(value);
	if (parsedString.success) {
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(parsedString.data)) {
			const parsed = Date.parse(parsedString.data);
			if (!Number.isNaN(parsed)) return parsed;
		}
		return parsedString.data;
	}
	const parsedPrimitive = numberOrBooleanSchema.safeParse(value);
	if (parsedPrimitive.success) return parsedPrimitive.data;
	return String(value);
};

const matchCondition = (row: TestRow, condition: Where): boolean => {
	const raw = row[condition.field] ?? null;
	const operator = condition.operator ?? "eq";
	const target = condition.value;
	if (operator === "eq") {
		return target === null
			? raw === null
			: comparableValue(raw) === comparableValue(target);
	}
	if (operator === "ne") {
		return target === null
			? raw !== null
			: comparableValue(raw) !== comparableValue(target);
	}
	if (operator === "in") {
		if (!Array.isArray(target)) return false;
		const left = comparableValue(raw);
		return target.some((item) => comparableValue(item) === left);
	}
	const left = comparableValue(raw);
	const right = comparableValue(target);
	if (left === null || right === null) return false;
	if (operator === "lt") return left < right;
	if (operator === "lte") return left <= right;
	if (operator === "gt") return left > right;
	if (operator === "gte") return left >= right;
	return false;
};

const matchesWhere = (row: TestRow, where?: Where[]): boolean => {
	if (!where || where.length === 0) return true;
	let matched = matchCondition(row, where[0]!);
	for (let index = 1; index < where.length; index += 1) {
		const condition = where[index]!;
		const result = matchCondition(row, condition);
		matched =
			condition.connector === "OR" ? matched || result : matched && result;
	}
	return matched;
};

const createInMemoryAdapter = (): DBAdapter => {
	const tables = new Map<string, TestRow[]>();
	const tableFor = (model: string): TestRow[] => {
		let rows = tables.get(model);
		if (!rows) {
			rows = [];
			tables.set(model, rows);
		}
		return rows;
	};
	const adapter = partialFake<DBAdapter>({
		now: async () => new Date(),
		create: async ({ model, data }) => {
			// SAFETY: in-memory test adapter copies flat column values written by plugin stores.
			const row = structuredClone(data as TestRow);
			tableFor(model).push(row);
			// SAFETY: callers parse returned rows with Zod.
			return structuredClone(row) as never;
		},
		findOne: async ({ model, where }) => {
			const found = tableFor(model).find((row) => matchesWhere(row, where));
			// SAFETY: callers parse returned rows with Zod.
			return (found ? structuredClone(found) : null) as never;
		},
		findMany: async ({ model, where, limit }) => {
			let rows = tableFor(model)
				.filter((row) => matchesWhere(row, where))
				.map((row) => structuredClone(row));
			if (limit !== undefined) rows = rows.slice(0, limit);
			// SAFETY: callers parse returned rows with Zod.
			return rows as never;
		},
		update: async ({ model, where, update }) => {
			const row = tableFor(model).find((candidate) =>
				matchesWhere(candidate, where),
			);
			if (!row) return null;
			// SAFETY: in-memory test adapter merges flat column updates from plugin stores.
			Object.assign(row, structuredClone(update as TestRow));
			// SAFETY: callers parse returned rows with Zod.
			return structuredClone(row) as never;
		},
	});
	adapter.transaction = async (callback) => callback(adapter);
	return adapter;
};

const b2cResultPayload = (
	originatorConversationId: string,
	conversationId: string,
	transactionId: string,
) => ({
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: originatorConversationId,
		ConversationID: conversationId,
		TransactionID: transactionId,
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionReceipt", Value: transactionId },
				{ Key: "TransactionAmount", Value: 50 },
				{ Key: "B2CUtilityAccountAvailableFunds", Value: 50000 },
				{ Key: "B2CWorkingAccountAvailableFunds", Value: 120000 },
			],
		},
	},
});

const createIntakeTestContext = (input: {
	plugins?: SenlyOptions["plugins"];
	paymentRegistry: ProviderRegistry;
	adapter?: DBAdapter;
	queued?: CallbackIntakeJobData[];
	rateLimit?: SenlyOptions["rateLimit"];
	logWarning?: (message: string, fields?: { action?: string }) => void;
}): PaymentContext => {
	const queued = input.queued ?? [];
	const adapter = input.adapter ?? createInMemoryAdapter();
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
		const corePaths = new Set<string>(DARAJA_CALLBACK_PATHS);
		const valid = defineSenlyPlugin({
			id: "valid",
			callbackIntake: [{ path: "valid/callbacks/result", verifyVia: "payout" }],
		});
		expect(() =>
			validatePluginGraph(collectPluginGraph([valid]), new Set(), corePaths),
		).not.toThrow();

		const collidingWithCore = defineSenlyPlugin({
			id: "hijack",
			callbackIntake: [
				{ path: DARAJA_CALLBACK_PATHS[0], verifyVia: "collect" },
			],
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
		const corePaths = new Set<string>(DARAJA_CALLBACK_PATHS);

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

describe("dynamic plugin callback intake mode & replay", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	const installTestDarajaEnv = () => {
		const env = {
			NODE_ENV: "test",
			DARAJA_CONSUMER_KEY: "test-key",
			DARAJA_CONSUMER_SECRET: "test-secret",
			DARAJA_BUSINESS_SHORT_CODE: "174379",
			DARAJA_PASS_KEY: "test-pass",
			DARAJA_CALLBACK_SOURCE_IPS: TRUSTED_IP,
			DARAJA_CALLBACK_TOKEN_SECRET: CALLBACK_TOKEN_SECRET,
		};
		return installDarajaSettings(
			env,
			parseDarajaSettings(env, { baseURL: BASE_URL }),
		);
	};

	it("returns null (503) for splits callback paths and rejects /splits/* envelopes when splits is not installed", async () => {
		const uninstall = installTestDarajaEnv();
		try {
			const queued: CallbackIntakeJobData[] = [];
			const registry = new ProviderRegistry().register(
				createTestDarajaAdapter(undefined, {
					...TEST_DARAJA_SETTINGS,
					callbackSourceIps: [TRUSTED_IP],
					callbackTokenSecret: CALLBACK_TOKEN_SECRET,
				}),
			);
			const ctx = createIntakeTestContext({
				plugins: [],
				paymentRegistry: registry,
				queued,
			});

			const response = await answerIntakeRequest(
				ctx,
				new Request(`${BASE_URL}${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=tok_1`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": TRUSTED_IP,
					},
					body: JSON.stringify({ ok: true }),
				}),
			);

			expect(response).toBeNull();
			expect(queued).toHaveLength(0);

			const sealed = sealCallbackIntake(
				{
					method: "POST",
					path: "splits/callbacks/mobile-money/result?t=tok_1",
					headers: {
						"content-type": "application/json",
						"content-length": null,
						"user-agent": null,
					},
					body: "{}",
					source_ip: TRUSTED_IP,
					received_at: Date.now(),
				},
				INSTANCE_SECRET,
			);
			expect(() => openCallbackIntake(sealed, INSTANCE_SECRET)).toThrow();

			const replay = replayCallbackIntake(ctx);
			let replayError: unknown;
			try {
				await replay(
					partialFake<Job<CallbackIntakeJobData>>({
						id: "job_removed_plugin",
						data: { sealed, size: 2 },
					}),
				);
			} catch (error) {
				replayError = error;
			}
			expect(replayError).toBeInstanceOf(Error);
			expect(isUnrecoverableError(replayError)).toBe(true);
			expect(
				replayError instanceof Error ? replayError.message : "",
			).not.toContain("SENLY_SECRET");
			expect(replayError instanceof Error ? replayError.message : "").toMatch(
				/not registered|active/i,
			);
		} finally {
			uninstall();
		}
	});

	it("accepts trusted splits callbacks during intake, enforces IP trust and payout port availability, and verifies token at original receivedAt on replay", async () => {
		const uninstall = installTestDarajaEnv();
		try {
			const t0 = new Date("2026-12-10T00:00:00.000Z");
			const tReplay = new Date(t0.getTime() + 25 * 60 * 60 * 1000);
			const nowSpy = vi.spyOn(realClock, "now").mockReturnValue(t0);

			const adapter = createInMemoryAdapter();
			const queued: CallbackIntakeJobData[] = [];
			const registry = new ProviderRegistry().register(
				createTestDarajaAdapter(undefined, {
					...TEST_DARAJA_SETTINGS,
					callbackSourceIps: [TRUSTED_IP],
					callbackTokenSecret: CALLBACK_TOKEN_SECRET,
				}),
			);
			const ctx = createIntakeTestContext({
				plugins: [splits()],
				paymentRegistry: registry,
				adapter,
				queued,
			});

			const recipient = await createRecipient(adapter, {
				name: "Partner One",
				destination: { type: "mobile_money", phoneNumber: "+254712345678" },
				mode: "manual",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				kind: "allocation_credit",
				amount: 5000,
				idempotencyKey: "alloc:pi_1:partner_one",
			});
			const payout = await createSplitPayoutRow(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				grossAmount: 5000,
				feeAmount: 0,
				netAmount: 5000,
				status: "processing",
				providerOriginatorConversationId: "orig_intake_1",
				providerConversationId: "conv_intake_1",
				idempotencyKey: "manual:intake:1",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				kind: "payout_reserved",
				amount: -5000,
				splitPayoutId: payout.id,
				idempotencyKey: `reserve:${payout.id}`,
			});

			const validToken = signCallbackToken(
				payout.id,
				CALLBACK_TOKEN_SECRET,
				new Date(t0.getTime() - 60_000),
			);
			const timeoutPayout = await createSplitPayoutRow(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				grossAmount: 3000,
				feeAmount: 0,
				netAmount: 3000,
				status: "processing",
				providerOriginatorConversationId: "orig_timeout_1",
				providerConversationId: "conv_timeout_1",
				idempotencyKey: "manual:intake:timeout:1",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				kind: "payout_reserved",
				amount: -3000,
				splitPayoutId: timeoutPayout.id,
				idempotencyKey: `reserve:${timeoutPayout.id}`,
			});
			const timeoutToken = signCallbackToken(
				timeoutPayout.id,
				CALLBACK_TOKEN_SECRET,
				new Date(t0.getTime() - 60_000),
			);
			const body = JSON.stringify(
				b2cResultPayload("orig_intake_1", "conv_intake_1", "RKTINTAKE1"),
			);

			const untrustedResp = await answerIntakeRequest(
				ctx,
				new Request(
					`${BASE_URL}${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-real-ip": UNTRUSTED_IP,
						},
						body,
					},
				),
			);
			expect(untrustedResp?.status).toBe(403);
			expect(queued).toHaveLength(0);

			const trustedResp = await answerIntakeRequest(
				ctx,
				new Request(
					`${BASE_URL}${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}&utm=relay`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"content-length": String(Buffer.byteLength(body)),
							"x-real-ip": TRUSTED_IP,
						},
						body,
					},
				),
			);
			expect(trustedResp?.status).toBe(200);
			expect(await trustedResp?.json()).toEqual({
				ResultCode: 0,
				ResultDesc: "Accepted",
			});
			expect(queued).toHaveLength(1);

			const timeoutResp = await answerIntakeRequest(
				ctx,
				new Request(
					`${BASE_URL}${SPLIT_MOBILE_MONEY_TIMEOUT_PATH}?t=${encodeURIComponent(timeoutToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-real-ip": TRUSTED_IP,
						},
						body: JSON.stringify({
							OriginatorConversationID: "orig_timeout_1",
							ConversationID: "conv_timeout_1",
						}),
					},
				),
			);
			expect(timeoutResp?.status).toBe(200);
			expect(queued).toHaveLength(2);

			const opened = openCallbackIntake(
				queued[0]!.sealed,
				INSTANCE_SECRET,
				collectPluginCallbackIntakePaths([splits()]),
			);
			expect(opened).toEqual({
				method: "POST",
				path: `splits/callbacks/mobile-money/result?${new URLSearchParams({ t: validToken }).toString()}`,
				headers: {
					"content-type": "application/json",
					"content-length": String(Buffer.byteLength(body)),
					"user-agent": null,
				},
				body,
				source_ip: TRUSTED_IP,
				received_at: t0.getTime(),
			});

			nowSpy.mockReturnValue(tReplay);
			const replay = replayCallbackIntake(ctx);
			const replayResult = await replay(
				partialFake<Job<CallbackIntakeJobData>>({
					id: "job_valid_1",
					data: queued[0]!,
				}),
			);
			expect(replayResult).toEqual({ status: 200 });
			const settled = await findSplitPayoutById(adapter, payout.id);
			expect(settled?.status).toBe("succeeded");
			expect(settled?.providerTransactionId).toBe("RKTINTAKE1");

			const timeoutReplayResult = await replay(
				partialFake<Job<CallbackIntakeJobData>>({
					id: "job_timeout_1",
					data: queued[1]!,
				}),
			);
			expect(timeoutReplayResult).toEqual({ status: 200 });
			const timedOut = await findSplitPayoutById(adapter, timeoutPayout.id);
			expect(timedOut?.status).toBe("failed");
			expect(timedOut?.retryable).toBe(true);
			expect(timedOut?.completedAt).toBe(t0.toISOString());

			const payout2 = await createSplitPayoutRow(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				grossAmount: 2000,
				feeAmount: 0,
				netAmount: 2000,
				status: "processing",
				providerOriginatorConversationId: "orig_intake_2",
				providerConversationId: "conv_intake_2",
				idempotencyKey: "manual:intake:2",
			});
			const expiredAtIntakeToken = signCallbackToken(
				payout2.id,
				CALLBACK_TOKEN_SECRET,
				new Date(t0.getTime() - 25 * 60 * 60 * 1000),
			);
			const body2 = JSON.stringify(
				b2cResultPayload("orig_intake_2", "conv_intake_2", "RKTINTAKE2"),
			);
			for (const badToken of [`${validToken}tampered`, expiredAtIntakeToken]) {
				const sealedBad = sealCallbackIntake(
					{
						method: "POST",
						path: `splits/callbacks/mobile-money/result?${new URLSearchParams({ t: badToken }).toString()}`,
						headers: {
							"content-type": "application/json",
							"content-length": null,
							"user-agent": null,
						},
						body: body2,
						source_ip: TRUSTED_IP,
						received_at: t0.getTime(),
					},
					INSTANCE_SECRET,
				);
				let badErr: unknown;
				try {
					await replay(
						partialFake<Job<CallbackIntakeJobData>>({
							id: "job_bad_tok",
							data: { sealed: sealedBad, size: Buffer.byteLength(body2) },
						}),
					);
				} catch (error) {
					badErr = error;
				}
				expect(badErr).toBeInstanceOf(Error);
				expect(isUnrecoverableError(badErr)).toBe(true);
				expect(badErr).toMatchObject({
					message: expect.stringContaining("401"),
				});
			}
			expect((await findSplitPayoutById(adapter, payout2.id))?.status).toBe(
				"processing",
			);
		} finally {
			uninstall();
		}
	});

	it("returns HTTP 503 during intake when no active provider exposes the requested verifyVia port, and resolves active twin adapters", async () => {
		const uninstall = installTestDarajaEnv();
		try {
			const collectOnlyRegistry = new ProviderRegistry().register(
				createTestDarajaAdapter(undefined, {
					...TEST_DARAJA_COLLECT_ONLY_SETTINGS,
					callbackSourceIps: [TRUSTED_IP],
				}),
			);
			const collectOnlyQueued: CallbackIntakeJobData[] = [];
			const collectOnlyCtx = createIntakeTestContext({
				plugins: [splits()],
				paymentRegistry: collectOnlyRegistry,
				queued: collectOnlyQueued,
			});

			const missingPortResp = await answerIntakeRequest(
				collectOnlyCtx,
				new Request(`${BASE_URL}${SPLIT_MOBILE_MONEY_RESULT_PATH}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": TRUSTED_IP,
					},
					body: "{}",
				}),
			);
			expect(missingPortResp?.status).toBe(503);
			expect(collectOnlyQueued).toHaveLength(0);

			const retiredRegistry = new ProviderRegistry().registerRetired(
				createTestInactiveDarajaAdapter({}),
			);
			const retiredQueued: CallbackIntakeJobData[] = [];
			const retiredCtx = createIntakeTestContext({
				plugins: [splits()],
				paymentRegistry: retiredRegistry,
				queued: retiredQueued,
			});
			const retiredResp = await answerIntakeRequest(
				retiredCtx,
				new Request(`${BASE_URL}${SPLIT_MOBILE_MONEY_RESULT_PATH}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": TRUSTED_IP,
					},
					body: "{}",
				}),
			);
			expect(retiredResp?.status).toBe(503);
			expect(retiredQueued).toHaveLength(0);

			const twinRegistry = new ProviderRegistry().registerTwin(
				createTestDarajaAdapter(undefined, {
					...TEST_DARAJA_SETTINGS,
					callbackSourceIps: [TRUSTED_IP],
				}),
			);
			const twinQueued: CallbackIntakeJobData[] = [];
			const twinCtx = createIntakeTestContext({
				plugins: [splits()],
				paymentRegistry: twinRegistry,
				queued: twinQueued,
			});
			const twinResp = await answerIntakeRequest(
				twinCtx,
				new Request(`${BASE_URL}${SPLIT_MOBILE_MONEY_RESULT_PATH}`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": TRUSTED_IP,
					},
					body: "{}",
				}),
			);
			expect(twinResp?.status).toBe(200);
			expect(twinQueued).toHaveLength(1);

			const collectPlugin = defineSenlyPlugin({
				id: "collect-hooks",
				callbackIntake: [
					{ path: "collect-hooks/notify", verifyVia: "collect" },
				],
				endpoints: () => ({
					notify: createPaymentEndpoint(
						"/collect-hooks/notify",
						{
							method: "POST",
							metadata: { scope: "http", public: true },
						},
						async () => ({ ok: true }),
					),
				}),
			});
			const collectQueued: CallbackIntakeJobData[] = [];
			const collectCtx = createIntakeTestContext({
				plugins: [collectPlugin],
				paymentRegistry: collectOnlyRegistry,
				queued: collectQueued,
			});
			const collectResp = await answerIntakeRequest(
				collectCtx,
				new Request(`${BASE_URL}/collect-hooks/notify`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-real-ip": TRUSTED_IP,
					},
					body: "{}",
				}),
			);
			expect(collectResp?.status).toBe(200);
			expect(collectQueued).toHaveLength(1);
		} finally {
			uninstall();
		}
	});

	it("fails fast during context init in SENLY_INTAKE=1 when plugin callbackIntake is invalid or collides with Core paths", async () => {
		vi.stubEnv("SENLY_INTAKE", "1");
		vi.stubEnv("SENLY_SECRET", INSTANCE_SECRET);
		vi.stubEnv("NODE_ENV", "test");
		try {
			const adapter = createInMemoryAdapter();
			const redis = partialFake<RedisClient>({
				get: async () => null,
				set: async () => undefined,
			});
			const collidingPlugin = defineSenlyPlugin({
				id: "hijack",
				callbackIntake: [
					{ path: DARAJA_CALLBACK_PATHS[0], verifyVia: "collect" },
				],
			});
			const invalidPathPlugin = defineSenlyPlugin({
				id: "bad-intake",
				callbackIntake: [{ path: "/leading/slash", verifyVia: "payout" }],
			});

			for (const badPlugin of [collidingPlugin, invalidPathPlugin]) {
				await expect(
					initContext(
						partialFake<SenlyOptions>({
							version: DEFAULT_VERSION,
							appName: "intake-fail-fast",
							baseURL: BASE_URL,
							database: () => adapter,
							redis,
							rateLimit: { enabled: false },
							plugins: [badPlugin],
						}),
						{
							NODE_ENV: "test",
							SENLY_SECRET: INSTANCE_SECRET,
							SENLY_INTAKE: "1",
						},
					),
				).rejects.toThrow();
			}
		} finally {
			await closeRunningSenly();
			resetRedis();
			Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
			vi.unstubAllEnvs();
		}
	});

	it("bypasses sliding-window callback rate limits during replay and treats HTTP 429 from routes as retryable", async () => {
		const uninstall = installTestDarajaEnv();
		const counts = new Map<string, number>();
		let consumeCalls = 0;
		const warnings: string[] = [];
		try {
			resetRedis();
			initializeRedis(
				partialFake<RedisClient>({
					async consume(
						key: string,
						maxRequests: number,
						windowSeconds: number,
					) {
						consumeCalls += 1;
						const count = (counts.get(key) ?? 0) + 1;
						counts.set(key, count);
						return {
							admitted: count <= maxRequests,
							count: Math.min(count, maxRequests),
							remaining: Math.max(0, maxRequests - count),
							reset: Date.now() + windowSeconds * 1000,
						};
					},
				}),
			);
			const nowSpy = vi
				.spyOn(realClock, "now")
				.mockReturnValue(new Date("2026-12-10T00:00:00.000Z"));
			const adapter = createInMemoryAdapter();
			const registry = new ProviderRegistry().register(
				createTestDarajaAdapter(undefined, {
					...TEST_DARAJA_SETTINGS,
					callbackSourceIps: [TRUSTED_IP],
					callbackTokenSecret: CALLBACK_TOKEN_SECRET,
				}),
			);
			const ctx = createIntakeTestContext({
				plugins: [splits()],
				paymentRegistry: registry,
				adapter,
				rateLimit: { enabled: true },
				logWarning: (_message, fields) => {
					if (fields?.action) warnings.push(fields.action);
				},
			});

			const recipient = await createRecipient(adapter, {
				name: "Burst Recipient",
				destination: { type: "mobile_money", phoneNumber: "+254712345679" },
				mode: "manual",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				kind: "allocation_credit",
				amount: 5000,
				idempotencyKey: "alloc:pi_burst:recipient",
			});
			const payout = await createSplitPayoutRow(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				grossAmount: 5000,
				feeAmount: 0,
				netAmount: 5000,
				status: "processing",
				providerOriginatorConversationId: "orig_burst_1",
				providerConversationId: "conv_burst_1",
				idempotencyKey: "manual:burst:1",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: "KES",
				kind: "payout_reserved",
				amount: -5000,
				splitPayoutId: payout.id,
				idempotencyKey: `reserve:${payout.id}`,
			});

			const token = signCallbackToken(
				payout.id,
				CALLBACK_TOKEN_SECRET,
				nowSpy(),
			);
			const body = JSON.stringify(
				b2cResultPayload("orig_burst_1", "conv_burst_1", "RKTBURST1"),
			);
			const sealed = sealCallbackIntake(
				{
					method: "POST",
					path: `splits/callbacks/mobile-money/result?${new URLSearchParams({ t: token }).toString()}`,
					headers: {
						"content-type": "application/json",
						"content-length": String(Buffer.byteLength(body)),
						"user-agent": null,
					},
					body,
					source_ip: TRUSTED_IP,
					received_at: nowSpy().getTime(),
				},
				INSTANCE_SECRET,
			);

			const replay = replayCallbackIntake(ctx);
			for (let index = 0; index < 130; index += 1) {
				const result = await replay(
					partialFake<Job<CallbackIntakeJobData>>({
						id: `job_burst_${index}`,
						data: { sealed, size: Buffer.byteLength(body) },
					}),
				);
				expect(result).toEqual({ status: 200 });
			}
			expect(consumeCalls).toBe(0);
			expect(warnings).toEqual([]);
			expect((await findSplitPayoutById(adapter, payout.id))?.status).toBe(
				"succeeded",
			);

			const rateLimitedPlugin = defineSenlyPlugin({
				id: "returns-429",
				callbackIntake: [{ path: "returns-429/cb", verifyVia: "payout" }],
				endpoints: () => ({
					cb: createPaymentEndpoint(
						"/returns-429/cb",
						{
							method: "POST",
							metadata: { scope: "http", public: true },
						},
						async () => {
							throw new ApiError(
								"Too many requests",
								"RATE_LIMIT_EXCEEDED",
								429,
							);
						},
					),
				}),
			});
			const ctx429 = createIntakeTestContext({
				plugins: [rateLimitedPlugin],
				paymentRegistry: registry,
			});
			const sealed429 = sealCallbackIntake(
				{
					method: "POST",
					path: "returns-429/cb",
					headers: {
						"content-type": "application/json",
						"content-length": null,
						"user-agent": null,
					},
					body: "{}",
					source_ip: TRUSTED_IP,
					received_at: nowSpy().getTime(),
				},
				INSTANCE_SECRET,
			);
			let err429: unknown;
			try {
				await replayCallbackIntake(ctx429)(
					partialFake<Job<CallbackIntakeJobData>>({
						id: "job_429",
						data: { sealed: sealed429, size: 2 },
					}),
				);
			} catch (error) {
				err429 = error;
			}
			expect(err429).toBeInstanceOf(Error);
			expect(isUnrecoverableError(err429)).toBe(false);
			expect(err429).toMatchObject({
				message: expect.stringContaining("429"),
			});
		} finally {
			resetRedis();
			uninstall();
		}
	});
});

describe("tunnel relay dynamic callback paths", () => {
	const config = {
		accountId: "acct1",
		apiToken: "tok",
		hostname: "pay.myapp.dev",
		workerName: "senly-my-app",
		tunnelName: "senly-my-app",
	};

	const fakeUploadClient = () => {
		const uploads: RelayUpload[] = [];
		const client = partialFake<CloudflareClient>({
			assertScriptsWritable: async () => undefined,
			findZone: async () => ({ id: "z1", name: "myapp.dev" }),
			getRelayHash: async () => null,
			uploadRelay: async (upload) => {
				uploads.push(upload);
			},
			ensureOriginlessRecord: async () => "created",
			ensureRoute: async () => "created",
		});
		return { client, uploads };
	};

	it("preserves exact 3 Core paths and hash when extraPaths is empty and appends splits paths when present", async () => {
		const coreOnly = relayCallbackPaths("/api/senly");
		expect(coreOnly).toEqual([
			"/api/senly/payment_intents/callback",
			"/api/senly/providers/daraja/c2b/confirmation",
			"/api/senly/providers/daraja/c2b/validation",
		]);
		expect(relayCallbackPaths("/api/senly", [])).toEqual(coreOnly);

		const withSplits = relayCallbackPaths(
			"/api/senly",
			collectPluginCallbackIntakePaths([splits()]),
		);
		expect(withSplits).toEqual([
			...coreOnly,
			"/api/senly/splits/callbacks/mobile-money/result",
			"/api/senly/splits/callbacks/mobile-money/timeout",
		]);

		expect(
			relayCallbackPaths("/api/senly", [
				"splits/callbacks/mobile-money/result",
				"splits/callbacks/mobile-money/result",
				DARAJA_CALLBACK_PATHS[0],
			]),
		).toEqual([...coreOnly, "/api/senly/splits/callbacks/mobile-money/result"]);

		const baseClient = fakeUploadClient();
		await provisionRelay({
			config,
			basePath: "/api/senly",
			client: baseClient.client,
			source: "export default {};",
		});
		const emptyExtrasClient = fakeUploadClient();
		await provisionRelay({
			config,
			basePath: "/api/senly",
			extraCallbackPaths: [],
			client: emptyExtrasClient.client,
			source: "export default {};",
		});
		expect(emptyExtrasClient.uploads[0]?.hash).toBe(
			baseClient.uploads[0]?.hash,
		);
		expect(
			relayHash({
				source: "export default {};",
				callbackPaths: coreOnly,
				allowedIps: [],
				key: "k",
			}),
		).toBe(
			relayHash({
				source: "export default {};",
				callbackPaths: relayCallbackPaths("/api/senly", []),
				allowedIps: [],
				key: "k",
			}),
		);

		const splitsClient = fakeUploadClient();
		await provisionRelay({
			config,
			basePath: "/api/senly",
			extraCallbackPaths: collectPluginCallbackIntakePaths([splits()]),
			client: splitsClient.client,
			source: "export default {};",
		});
		// SAFETY: `provisionRelay` emits `{ name, text? }` worker bindings for `CALLBACK_PATHS`.
		const bindings = splitsClient.uploads[0]?.bindings as Array<{
			name: string;
			text?: string;
		}>;
		const callbackPathsBinding = bindings.find(
			(binding) => binding.name === "CALLBACK_PATHS",
		);
		expect(JSON.parse(callbackPathsBinding?.text ?? "[]")).toEqual(withSplits);
	});

	it("passes splits callback intake paths from tunnel plugin init only when present", async () => {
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

			await plugin.init?.(makeTunnelCtx([]));
			expect(provision).toHaveBeenLastCalledWith({
				config: expect.objectContaining({
					workerName: "senly-test-app-pay-myapp-dev",
				}),
				basePath: "/api/senly",
				extraAllowedIps: [],
			});

			await plugin.init?.(makeTunnelCtx([splits()]));

			expect(provision).toHaveBeenLastCalledWith(
				expect.objectContaining({
					basePath: "/api/senly",
					extraCallbackPaths: [
						"splits/callbacks/mobile-money/result",
						"splits/callbacks/mobile-money/timeout",
					],
				}),
			);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
