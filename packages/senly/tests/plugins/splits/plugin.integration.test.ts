import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { buildSchema, diffSchema, introspect } from "@senly/schema/engine";
import {
	CollectionMethod,
	PaymentIntentStatus,
	RefundStatus,
	Currency,
	DEFAULT_CURRENCY,
	Model,
	Price,
	Product,
	TaxBehavior,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import * as z from "zod";

import { router } from "@/core/api";
import { senlyTables } from "@/core/db/schema";
import { createSenly, createSenlyEndpoint } from "@/core/init";
import { defineSenlyPlugin } from "@/core/plugins";
import {
	SPLIT_ERROR_CODES,
	type SplitsClient,
	splits,
} from "@/core/plugins/builtin";
import { collectPluginGraph } from "@/core/plugins/collect";
import { linkPlugins } from "@/core/plugins/link";
import { dispatchPluginLifecycleHook } from "@/core/plugins/run";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import { releaseDuePendingSplits } from "@/core/plugins/splits/allocation";
import { SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT } from "@/core/plugins/splits/payouts";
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
import { resolveSplitsOptions } from "@/core/plugins/splits/types";
import type { PluginNamespacesFromPlugins } from "@/core/plugins/types";
import { validatePluginGraph } from "@/core/plugins/validate";
import { resetRedis } from "@/core/redis";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { JsonValue } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createDarajaRegistry,
	darajaFixtureEnv,
	testDarajaProvider,
} from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestDatabase,
	type TestDatabase,
} from "@/test-support/pg-harness";
import { createTestRedis, type TestRedis } from "@/test-support/redis-harness";
import { testClockUnavailable } from "@/test-support/test-clock-harness";

type TestCell = JsonValue | Date | undefined;
type TestRow = Record<string, TestCell>;

const BASE_URL = "https://merchant.example";
const INSTANCE_SECRET =
	"7a9c1e3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c";
const CALLBACK_TOKEN_SECRET =
	"b2c4e6f8a0c2e4f6a8b0c2d4e6f8a0b2c4d6e8f0a2b4c6d8e0f2a4b6c8d0e2f4";
const ALLOWED_CALLBACK_IP = "203.0.113.10";
const UNLISTED_CALLBACK_IP = "198.51.100.99";

const splitEnv = {
	...darajaFixtureEnv(),
	DARAJA_CALLBACK_SOURCE_IPS: ALLOWED_CALLBACK_IP,
	DARAJA_CALLBACK_TOKEN_SECRET: CALLBACK_TOKEN_SECRET,
	DARAJA_B2C_INITIATOR_NAME: "testapi",
	DARAJA_B2C_SECURITY_CREDENTIAL: "test-security-credential",
};

const stringSchema = z.string();
const numberOrBooleanSchema = z.union([z.number(), z.boolean()]);

const comparableValue = (
	value: TestCell | Where["value"],
): number | string | boolean | null => {
	if (value === null || value === undefined) return null;
	if (value instanceof Date) return value.getTime();
	const asString = stringSchema.safeParse(value);
	if (asString.success) {
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(asString.data)) {
			const parsed = Date.parse(asString.data);
			if (!Number.isNaN(parsed)) return parsed;
		}
		return asString.data;
	}
	const primitive = numberOrBooleanSchema.safeParse(value);
	if (primitive.success) return primitive.data;
	return String(value);
};

const matchCondition = (row: TestRow, condition: Where): boolean => {
	const raw = row[condition.field] ?? null;
	const operator = condition.operator ?? "eq";
	const target = condition.value;

	if (operator === "eq") {
		if (target === null) return raw === null;
		return comparableValue(raw) === comparableValue(target);
	}
	if (operator === "ne") {
		if (target === null) return raw !== null;
		return comparableValue(raw) !== comparableValue(target);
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
	const cloneRow = (row: TestRow): TestRow => structuredClone(row);

	const adapter = partialFake<DBAdapter>({
		now: async () => new Date(),
		create: async ({ model, data }) => {
			// SAFETY: in-memory test double copies flat column values written by store helpers.
			const row = cloneRow(data as TestRow);
			tableFor(model).push(row);
			// SAFETY: callers parse returned rows with Zod.
			return cloneRow(row) as never;
		},
		findOne: async ({ model, where }) => {
			const found = tableFor(model).find((row) => matchesWhere(row, where));
			// SAFETY: callers parse returned rows with Zod.
			return (found ? cloneRow(found) : null) as never;
		},
		findMany: async ({ model, where, limit, sortBy }) => {
			let rows = tableFor(model)
				.filter((row) => matchesWhere(row, where))
				.map(cloneRow);
			if (sortBy) {
				const direction = sortBy.direction === "desc" ? -1 : 1;
				rows = rows.sort((left, right) => {
					const a = comparableValue(left[sortBy.field]);
					const b = comparableValue(right[sortBy.field]);
					if (a === b) return 0;
					if (a === null) return -direction;
					if (b === null) return direction;
					return a < b ? -direction : direction;
				});
			}
			if (limit !== undefined) {
				rows = rows.slice(0, limit);
			}
			// SAFETY: callers parse returned rows with Zod.
			return rows as never;
		},
		update: async ({ model, where, update }) => {
			const row = tableFor(model).find((candidate) =>
				matchesWhere(candidate, where),
			);
			if (!row) return null;
			// SAFETY: in-memory test double merges flat column updates from store helpers.
			Object.assign(row, cloneRow(update as TestRow));
			// SAFETY: callers parse returned rows with Zod.
			return cloneRow(row) as never;
		},
	});
	adapter.transaction = async (callback) => callback(adapter);
	return adapter;
};

const createB2cResultPayload = (input: {
	originatorConversationId: string;
	conversationId: string;
	transactionId: string;
	amountMajor: number;
}) => ({
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: input.originatorConversationId,
		ConversationID: input.conversationId,
		TransactionID: input.transactionId,
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionReceipt", Value: input.transactionId },
				{ Key: "TransactionAmount", Value: input.amountMajor },
				{
					Key: "ReceiverPartyPublicName",
					Value: "254712345678 - Test Partner",
				},
				{ Key: "TransactionCompletedDateTime", Value: "10.12.2026 13:05:00" },
				{ Key: "B2CUtilityAccountAvailableFunds", Value: 50000 },
				{ Key: "B2CWorkingAccountAvailableFunds", Value: 120000 },
			],
		},
	},
});

const b2cSendBodySchema = z.object({
	OriginatorConversationID: z.string().min(1),
	ResultURL: z.string().url(),
	QueueTimeOutURL: z.string().url(),
	Amount: z.number(),
	PartyB: z.string(),
});

describe("splits plugin manifest and callback HTTP security", () => {
	it("exposes splits plugin metadata, schema, events, and passes plugin graph validation", () => {
		const plugin = splits();
		expect(plugin.id).toBe("splits");
		expect(plugin.version).toBe("1.0.0");
		expect(Object.keys(plugin.schema?.tables ?? {})).toEqual([
			"splitRecipients",
			"splitRules",
			"splitLedgerEntries",
			"splitPayouts",
			"splitRefundReceipts",
			"splitOutbox",
		]);
		expect(SPLIT_ERROR_CODES).toContain("SPLIT_RECIPIENT_NOT_FOUND");
		expect(SPLIT_ERROR_CODES).toContain("SPLIT_PAYOUT_NOT_RETRYABLE");

		const graph = collectPluginGraph([plugin]);
		expect(() =>
			validatePluginGraph(
				graph,
				new Set(["customers", "invoices", "payment_intents", "payouts"]),
			),
		).not.toThrow();
		expect(graph.nodes[0]?.namespace).toBe("splits");

		type SplitsNamespace = PluginNamespacesFromPlugins<
			[typeof plugin]
		>["splits"];
		const _verifyClientContract = (client: SplitsNamespace): SplitsClient =>
			client;
		expect(_verifyClientContract).toBeInstanceOf(Function);
	});

	it("swallows non-retryable state changes in retryAutomaticPayout job with a warning log", async () => {
		const plugin = splits();
		const adapter = createInMemoryAdapter();
		const warnings: string[] = [];
		const ctx = partialFake<PaymentContext>({
			appName: "splits-retry-job-test",
			baseURL: `${BASE_URL}/api/billing`,
			version: DEFAULT_VERSION,
			secret: INSTANCE_SECRET,
			options: partialFake<SenlyOptions>({
				version: DEFAULT_VERSION,
				rateLimit: { enabled: false },
			}),
			adapter,
			internalAdapter: {},
			logger: {
				info: () => undefined,
				warn: () => undefined,
				error: () => undefined,
				logWarning: () => undefined,
			},
		});

		const [resolved] = linkPlugins(
			ctx,
			collectPluginGraph([plugin]),
			new Map(),
		);
		expect(resolved).toBeDefined();
		const pluginCtx = resolved!.pluginContext;
		pluginCtx.logger = {
			...pluginCtx.logger,
			warn: (message: string) => {
				warnings.push(message);
			},
		};
		const jobs = plugin.jobs?.(pluginCtx);
		const retryJob = jobs?.[SPLIT_JOB_RETRY_AUTOMATIC_PAYOUT];
		expect(retryJob).toBeDefined();

		// SAFETY: retryAutomaticPayout job definition expects RetryAutomaticPayoutJobPayload ({ splitPayoutId }).
		const retryPayload = { splitPayoutId: "sppo_missing" } as never;
		await expect(
			retryJob!.handler(retryPayload, pluginCtx),
		).resolves.toBeUndefined();
		expect(warnings).toHaveLength(1);
	});

	it("separates rpc endpoints from http-only callbacks during plugin linking", () => {
		const plugin = splits();
		const adapter = createInMemoryAdapter();
		const ctx = partialFake<PaymentContext>({
			appName: "splits-test",
			baseURL: `${BASE_URL}/api/billing`,
			version: DEFAULT_VERSION,
			secret: INSTANCE_SECRET,
			options: partialFake<SenlyOptions>({
				version: DEFAULT_VERSION,
				rateLimit: { enabled: false },
				trustedIpHeaders: ["x-forwarded-for"],
			}),
			adapter,
			internalAdapter: {},
			logger: {
				info: () => undefined,
				warn: () => undefined,
				error: () => undefined,
				logWarning: () => undefined,
			},
		});

		const [resolved] = linkPlugins(
			ctx,
			collectPluginGraph([plugin]),
			new Map(),
		);
		expect(resolved).toBeDefined();

		const rpcKeys = Object.keys(resolved?.rpcEndpoints ?? {}).sort();
		expect(rpcKeys).toEqual(["balances", "payouts", "recipients", "rules"]);
		expect("callbacks" in (resolved?.rpcEndpoints ?? {})).toBe(false);

		const routerKeys = Object.keys(resolved?.endpoints ?? {}).sort();
		expect(routerKeys).toEqual([
			"balances",
			"callbacks",
			"payouts",
			"recipients",
			"rules",
		]);
		expect(resolved?.endpoints?.callbacks).toBeDefined();
	});

	it("rejects unlisted IPs with HTTP 403 and invalid callback tokens with HTTP 401 before touching split_payouts", async () => {
		const paymentRegistry = await createDarajaRegistry(splitEnv);

		try {
			const adapter = createInMemoryAdapter();
			const emittedEvents: string[] = [];
			const plugin = splits();

			const ctx = partialFake<PaymentContext>({
				appName: "splits-security-test",
				baseURL: `${BASE_URL}/api/billing`,
				version: DEFAULT_VERSION,
				secret: INSTANCE_SECRET,
				options: partialFake<SenlyOptions>({
					version: DEFAULT_VERSION,
					rateLimit: { enabled: false },
					trustedIpHeaders: ["x-forwarded-for"],
				}),
				adapter,
				internalAdapter: {
					createEvent: async (input) => {
						emittedEvents.push(input.type);
						return partialFake({
							id: `evt_${emittedEvents.length}`,
							type: input.type,
						});
					},
					findWebhookDeliveriesByEvent: async () => [],
				},
				paymentRegistry,
				runtimeEvents: {
					emit: (event) => event,
				},
				logger: {
					info: () => undefined,
					warn: () => undefined,
					error: () => undefined,
					logWarning: () => undefined,
				},
			});

			const [resolved] = linkPlugins(
				ctx,
				collectPluginGraph([plugin]),
				new Map(),
			);
			expect(resolved).toBeDefined();
			ctx.plugins = resolved ? [resolved] : [];
			ctx.pluginNamespaces = resolved
				? { [resolved.namespace]: resolved.endpoints ?? {} }
				: {};

			const recipient = await createRecipient(adapter, {
				name: "Partner Alpha",
				destination: { type: "mobile_money", phoneNumber: "+254712345678" },
				mode: "manual",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 5000,
				idempotencyKey: "alloc:pi_sec_1:payment:partner",
			});
			const payout = await createSplitPayoutRow(adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 5000,
				feeAmount: 0,
				netAmount: 5000,
				status: "processing",
				providerOriginatorConversationId: "orig_sec_1",
				providerConversationId: "conv_sec_1",
				idempotencyKey: "manual:sec:1",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "payout_reserved",
				amount: -5000,
				splitPayoutId: payout.id,
				idempotencyKey: `reserve:${payout.id}`,
			});

			const validToken = paymentRegistry.configured!.payoutSources[0]!
				.splitPayout!({
				resultCallbackPath: SPLIT_MOBILE_MONEY_RESULT_PATH,
				timeoutCallbackPath: SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
			}).signCallbackToken(payout.id, new Date())!;
			const payload = createB2cResultPayload({
				originatorConversationId: "orig_sec_1",
				conversationId: "conv_sec_1",
				transactionId: "RKTSEC001",
				amountMajor: 50,
			});

			const { handler } = router(ctx);

			const unlistedResponse = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": UNLISTED_CALLBACK_IP,
						},
						body: JSON.stringify(payload),
					},
				),
			);
			expect(unlistedResponse.status).toBe(403);
			expect((await findSplitPayoutById(adapter, payout.id))?.status).toBe(
				"processing",
			);

			const missingIpResponse = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
						},
						body: JSON.stringify(payload),
					},
				),
			);
			expect(missingIpResponse.status).toBe(403);
			expect((await findSplitPayoutById(adapter, payout.id))?.status).toBe(
				"processing",
			);

			const badTokenResponse = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=invalid-token`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": ALLOWED_CALLBACK_IP,
						},
						body: JSON.stringify(payload),
					},
				),
			);
			expect(badTokenResponse.status).toBe(401);
			expect((await findSplitPayoutById(adapter, payout.id))?.status).toBe(
				"processing",
			);

			const unlistedTimeoutResponse = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_TIMEOUT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": UNLISTED_CALLBACK_IP,
						},
						body: JSON.stringify({
							OriginatorConversationID: "orig_sec_1",
							ConversationID: "conv_sec_1",
						}),
					},
				),
			);
			expect(unlistedTimeoutResponse.status).toBe(403);
			expect((await findSplitPayoutById(adapter, payout.id))?.status).toBe(
				"processing",
			);

			for (const [key, value] of [
				["TransactionAmount", 51],
				["ReceiverPartyPublicName", "254712345679 - Different partner"],
				["TransactionCompletedDateTime", "31.02.2026 12:00:00"],
				["Currency", "USD"],
			] as const) {
				const invalid = structuredClone(payload);
				const params: { Key: string; Value: string | number }[] =
					invalid.Result.ResultParameters.ResultParameter;
				const index = params.findIndex((item) => item.Key === key);
				params[index === -1 ? params.length : index] = {
					Key: key,
					Value: value,
				};
				const ignored = await handler(
					new Request(
						`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
						{
							method: "POST",
							headers: {
								"content-type": "application/json",
								"x-forwarded-for": ALLOWED_CALLBACK_IP,
							},
							body: JSON.stringify(invalid),
						},
					),
				);
				expect(ignored.status).toBe(200);
				expect((await findSplitPayoutById(adapter, payout.id))?.status).toBe(
					"processing",
				);
				expect(emittedEvents).toEqual([]);
			}

			const validResponse = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": ALLOWED_CALLBACK_IP,
						},
						body: JSON.stringify(payload),
					},
				),
			);
			expect(validResponse.status).toBe(200);
			const settled = await findSplitPayoutById(adapter, payout.id);
			expect(settled?.status).toBe("succeeded");
			expect(settled?.providerTransactionId).toBe("RKTSEC001");
			expect(emittedEvents).toContain("split.payout.succeeded");
		} finally {
			await paymentRegistry.configured?.shutdown();
		}
	});

	it("exposes lazy baseURL and tunnelURL getters on linked plugin contexts", async () => {
		const adapter = createInMemoryAdapter();
		let capturedPluginCtx: { baseURL: string; tunnelURL?: string } | undefined;
		const probePlugin = defineSenlyPlugin({
			id: "probe",
			endpoints: (pluginCtx) => {
				capturedPluginCtx = pluginCtx;
				return {
					inspectUrls: createSenlyEndpoint(
						"/probe/urls",
						{ method: "GET" },
						async () => ({
							baseURL: pluginCtx.baseURL,
							tunnelURL: pluginCtx.tunnelURL ?? null,
						}),
					),
				};
			},
		});

		const ctx = partialFake<PaymentContext>({
			appName: "lazy-url-test",
			baseURL: "",
			tunnelURL: undefined,
			version: DEFAULT_VERSION,
			secret: INSTANCE_SECRET,
			options: partialFake<SenlyOptions>({
				version: DEFAULT_VERSION,
				rateLimit: { enabled: false },
			}),
			adapter,
			internalAdapter: {
				createEvent: async () => partialFake({ id: "evt_1", type: "probe" }),
				findWebhookDeliveriesByEvent: async () => [],
			},
			paymentRegistry: {
				router: () => ({
					byInboundPath: () => null,
				}),
			},
			runtimeEvents: {
				emit: (event) => event,
			},
			logger: {
				info: () => undefined,
				warn: () => undefined,
				error: () => undefined,
				logWarning: () => undefined,
			},
		});

		const [resolved] = linkPlugins(
			ctx,
			collectPluginGraph([probePlugin]),
			new Map(),
		);
		expect(resolved).toBeDefined();
		expect(capturedPluginCtx?.baseURL).toBe("");
		expect(capturedPluginCtx?.tunnelURL).toBeUndefined();

		ctx.baseURL = "https://lazy.example.com/api/billing";
		ctx.tunnelURL = "https://tunnel-demo.trycloudflare.com";
		expect(capturedPluginCtx?.baseURL).toBe(
			"https://lazy.example.com/api/billing",
		);
		expect(capturedPluginCtx?.tunnelURL).toBe(
			"https://tunnel-demo.trycloudflare.com",
		);

		ctx.plugins = resolved ? [resolved] : [];
		ctx.pluginNamespaces = resolved
			? { [resolved.namespace]: resolved.endpoints ?? {} }
			: {};

		const { handler } = router(ctx, { routeServerOnly: "all" });
		const updatedRes = await handler(
			new Request("https://lazy.example.com/api/billing/probe/urls", {
				method: "GET",
			}),
		);
		expect(updatedRes.status).toBe(200);
		expect(await updatedRes.json()).toEqual({
			baseURL: "https://lazy.example.com/api/billing",
			tunnelURL: "https://tunnel-demo.trycloudflare.com",
		});
	});

	it("returns HTTP 400 across splits RPC and callback routes on USD currency, off-step payout amounts, duplicate shares, and malformed callback payloads", async () => {
		const paymentRegistry = await createDarajaRegistry(splitEnv);

		try {
			const adapter = createInMemoryAdapter();
			const plugin = splits();
			const ctx = partialFake<PaymentContext>({
				appName: "splits-validation-test",
				baseURL: `${BASE_URL}/api/billing`,
				version: DEFAULT_VERSION,
				secret: INSTANCE_SECRET,
				options: partialFake<SenlyOptions>({
					version: DEFAULT_VERSION,
					rateLimit: { enabled: false },
					trustedIpHeaders: ["x-forwarded-for"],
				}),
				adapter,
				internalAdapter: {
					createEvent: async (input) =>
						partialFake({
							id: "evt_val_1",
							type: input.type,
						}),
					findWebhookDeliveriesByEvent: async () => [],
				},
				paymentRegistry,
				runtimeEvents: {
					emit: (event) => event,
				},
				logger: {
					info: () => undefined,
					warn: () => undefined,
					error: () => undefined,
					logWarning: () => undefined,
				},
			});

			const [resolved] = linkPlugins(
				ctx,
				collectPluginGraph([plugin]),
				new Map(),
			);
			expect(resolved).toBeDefined();
			ctx.plugins = resolved ? [resolved] : [];
			ctx.pluginNamespaces = resolved
				? { [resolved.namespace]: resolved.endpoints ?? {} }
				: {};

			const recipient = await createRecipient(adapter, {
				name: "Partner Gamma",
				destination: { type: "mobile_money", phoneNumber: "+254712345678" },
				mode: "manual",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 10_000,
				idempotencyKey: "alloc:pi_val_1:payment:partner",
			});
			const payout = await createSplitPayoutRow(adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				grossAmount: 5_000,
				feeAmount: 0,
				netAmount: 5_000,
				status: "processing",
				providerOriginatorConversationId: "orig_val_1",
				providerConversationId: "conv_val_1",
				idempotencyKey: "manual:val:1",
			});
			await appendLedgerEntry(adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "payout_reserved",
				amount: -5_000,
				splitPayoutId: payout.id,
				idempotencyKey: `reserve:${payout.id}`,
			});
			const validToken = paymentRegistry.configured!.payoutSources[0]!
				.splitPayout!({
				resultCallbackPath: SPLIT_MOBILE_MONEY_RESULT_PATH,
				timeoutCallbackPath: SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
			}).signCallbackToken(payout.id, new Date())!;

			const { handler } = router(ctx, { routeServerOnly: "all" });

			const usdBalanceRes = await handler(
				new Request(
					`${BASE_URL}/api/billing/splits/balances/retrieve?recipientId=${recipient.id}&currency=${Currency.USD}`,
					{ method: "GET" },
				),
			);
			expect(usdBalanceRes.status).toBe(400);

			const usdPayoutRes = await handler(
				new Request(`${BASE_URL}/api/billing/splits/payouts`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						recipientId: recipient.id,
						currency: Currency.USD,
					}),
				}),
			);
			expect(usdPayoutRes.status).toBe(400);

			const offStepPayoutRes = await handler(
				new Request(`${BASE_URL}/api/billing/splits/payouts`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						recipientId: recipient.id,
						currency: DEFAULT_CURRENCY,
						amount: 1050,
					}),
				}),
			);
			expect(offStepPayoutRes.status).toBe(400);

			const dupRuleRes = await handler(
				new Request(`${BASE_URL}/api/billing/splits/rules`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						scope: { type: "account" },
						currency: DEFAULT_CURRENCY,
						shares: [
							{ recipientId: recipient.id, basisPoints: 2000 },
							{ recipientId: recipient.id, basisPoints: 3000 },
						],
					}),
				}),
			);
			expect(dupRuleRes.status).toBe(400);

			const invalidJsonCallbackRes = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": ALLOWED_CALLBACK_IP,
						},
						body: "not-valid-json{",
					},
				),
			);
			expect(invalidJsonCallbackRes.status).toBe(400);

			const malformedBodyCallbackRes = await handler(
				new Request(
					`${BASE_URL}/api/billing${SPLIT_MOBILE_MONEY_RESULT_PATH}?t=${encodeURIComponent(validToken)}`,
					{
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": ALLOWED_CALLBACK_IP,
						},
						body: JSON.stringify({ invalid: true }),
					},
				),
			);
			expect(malformedBodyCallbackRes.status).toBe(400);
		} finally {
			await paymentRegistry.configured?.shutdown();
		}
	});
});

describe.skipIf(testClockUnavailable() !== null)(
	"splits plugin end-to-end integration (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let testRedis: TestRedis;
		let redisClient: Redis;
		let billing: ReturnType<typeof createSenly<SenlyOptions>>;
		let context: PaymentContext;
		let fetchSpy: ReturnType<typeof vi.spyOn>;
		const savedEnv: Record<string, string | undefined> = {};
		const capturedDispatches: Array<{
			originatorConversationId: string;
			conversationId: string;
			resultUrl: string;
			timeoutUrl: string;
			amount: number;
			phoneNumber: string;
		}> = [];

		beforeAll(async () => {
			const envOverrides = {
				NODE_ENV: "development",
				SENLY_STUDIO: undefined,
				SENLY_SECRET: INSTANCE_SECRET,
			} satisfies Record<string, string | undefined>;
			for (const [key, value] of Object.entries(envOverrides)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}

			const realFetch = globalThis.fetch;
			fetchSpy = vi
				.spyOn(globalThis, "fetch")
				.mockImplementation(async (input, init) => {
					const url = String(input instanceof Request ? input.url : input);
					if (!url.includes("safaricom.co.ke")) {
						return realFetch(input, init);
					}
					if (url.includes("/oauth/v1/generate")) {
						return Response.json({
							access_token: "test-access-token",
							expires_in: "3599",
						});
					}
					if (url.includes("/mpesa/b2c/")) {
						const bodyText = stringSchema.safeParse(init?.body);
						const rawBody = bodyText.success ? JSON.parse(bodyText.data) : {};
						const parsed = b2cSendBodySchema.parse(rawBody);
						const conversationId = `AG_CONV_${capturedDispatches.length + 1}`;
						capturedDispatches.push({
							originatorConversationId: parsed.OriginatorConversationID,
							conversationId,
							resultUrl: parsed.ResultURL,
							timeoutUrl: parsed.QueueTimeOutURL,
							amount: parsed.Amount,
							phoneNumber: parsed.PartyB,
						});
						return Response.json({
							ConversationID: conversationId,
							OriginatorConversationID: parsed.OriginatorConversationID,
							ResponseCode: "0",
							ResponseDescription: "Accept the service request successfully.",
						});
					}
					return new Response("{}", { status: 500 });
				});

			database = await createTestDatabase();
			const splitsPlugin = splits();
			const pool = database.pool;
			const plan = diffSchema({
				live: await introspect({
					dialect: "postgres",
					query: async (sql, params) =>
						pool.query(sql, params ? [...params] : []),
				}),
				acceptDataLoss: false,
				dialect: "postgres",
				schema: buildSchema({
					tables: senlyTables,
					plugins: pluginSchemasToSchemaPlugins([splitsPlugin]),
				}),
			});
			expect(plan.refusals).toEqual([]);
			for (const statement of plan.statements) {
				await database.pool.query(statement.sql);
			}

			testRedis = await createTestRedis();
			redisClient = new Redis({
				host: testRedis.host,
				port: testRedis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await redisClient.connect();
			resetRedis();

			billing = createSenly<SenlyOptions>({
				appName: "splits-e2e-test",
				providers: { daraja: testDarajaProvider(splitEnv) },
				mode: "test",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: database.pool,
				redis: ioRedisAdapter({ client: redisClient }),
				trustedIpHeaders: ["x-forwarded-for"],
				plugins: [splitsPlugin],
			});
			context = await billing.$context;
		}, 120_000);

		afterAll(async () => {
			await billing?.close();
			fetchSpy?.mockRestore();
			resetRedis();
			redisClient?.disconnect();
			await testRedis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		test("allocates a product split, dispatches manual payout, enforces callback IP/token, and settles in PostgreSQL", async () => {
			// SAFETY: createSenly registered splits(), so billing exposes the splits RPC namespace.
			const sdk = billing as typeof billing & { splits: SplitsClient };

			expect(
				Object.keys(context.pluginApiNamespaces.splits ?? {}).sort(),
			).toEqual(["balances", "payouts", "recipients", "rules"]);
			expect("callbacks" in (context.pluginApiNamespaces.splits ?? {})).toBe(
				false,
			);

			const recipient = await sdk.splits.recipients.create({
				name: "Northwind Studio",
				externalId: "studio-001",
				destination: {
					type: "mobile_money",
					phoneNumber: "0712345678",
				},
				mode: "manual",
			});
			expect(recipient.id).toMatch(/^spr_/);
			expect(recipient.destination.phoneNumber).toBe("+254712345678");
			expect(recipient.mode).toBe("manual");

			const retrievedRecipient = await sdk.splits.recipients.retrieve({
				recipientId: recipient.id,
			});
			expect(retrievedRecipient.id).toBe(recipient.id);

			const product = await context.internalAdapter.createProduct({
				name: "Design Template Pack",
				type: Product.SERVICE,
				active: true,
			});
			const price = await context.internalAdapter.createPrice({
				product_id: product.id,
				currency: DEFAULT_CURRENCY,
				unit_amount: 10_000,
				type: Price.ONE_TIME,
				pricing_model: Model.FLAT,
				tax_behavior: TaxBehavior.EXCLUSIVE,
				active: true,
			});

			const rule = await sdk.splits.rules.create({
				scope: { type: "product", productId: product.id },
				currency: DEFAULT_CURRENCY,
				shares: [{ recipientId: recipient.id, basisPoints: 7000 }],
			});
			expect(rule.id).toMatch(/^spru_/);
			expect(rule.active).toBe(true);

			const customer = await context.internalAdapter.createCustomer({
				email: "buyer-e2e@example.com",
				first_name: "Alex",
				last_name: "Mercer",
			});
			const invoice = await context.internalAdapter.createInvoice({
				customer_id: customer.id,
				currency: DEFAULT_CURRENCY,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			await context.internalAdapter.createInvoiceItem({
				invoice_id: invoice.id,
				price_id: price.id,
				description: "Design Template Pack",
				quantity: 1,
				unit_amount: 10_000,
				currency: DEFAULT_CURRENCY,
			});
			const paymentIntent = await context.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: DEFAULT_CURRENCY,
				customer_id: customer.id,
				invoice_id: invoice.id,
				phone_number: "+254700000001",
			});

			await dispatchPluginLifecycleHook(context.plugins, "onPaymentSucceeded", {
				paymentIntentId: paymentIntent.id,
			});

			const balanceAfterAlloc = await sdk.splits.balances.retrieve({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			});
			expect(balanceAfterAlloc).toEqual({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				pending: 0,
				available: 7000,
				reserved: 0,
				paidTotal: 0,
			});

			const entriesAfterAlloc = await sdk.splits.balances.entries({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			});
			expect(entriesAfterAlloc.data).toHaveLength(1);
			expect(entriesAfterAlloc.data[0]?.kind).toBe("allocation_credit");
			expect(entriesAfterAlloc.data[0]?.amount).toBe(7000);

			const createdPayout = await sdk.splits.payouts.create({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			});
			expect(createdPayout.id).toMatch(/^sppo_/);
			expect(createdPayout.grossAmount).toBe(7000);
			expect(createdPayout.netAmount).toBe(7000);
			expect(createdPayout.status).toBe("pending");

			const dispatched = await vi.waitFor(
				async () => {
					const current = await sdk.splits.payouts.retrieve({
						splitPayoutId: createdPayout.id,
					});
					const call = capturedDispatches.find(
						(item) => item.originatorConversationId === createdPayout.id,
					);
					if (current.status !== "processing" || !call) {
						throw new Error(`Waiting for dispatch; status=${current.status}`);
					}
					return call;
				},
				{ timeout: 15_000, interval: 100 },
			);

			expect(dispatched.amount).toBe(70);
			await vi.waitFor(async () => {
				expect(
					await context.internalAdapter.findEventByIdempotencyKey(
						"split.payout.created:" + createdPayout.id,
					),
				).toBeTruthy();
			});
			expect(dispatched.resultUrl).toContain(SPLIT_MOBILE_MONEY_RESULT_PATH);

			const callbackBody = createB2cResultPayload({
				originatorConversationId: dispatched.originatorConversationId,
				conversationId: dispatched.conversationId,
				transactionId: "RKTQDM7W6S",
				amountMajor: 70,
			});

			const forbiddenResponse = await billing.handler(
				new Request(dispatched.resultUrl, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-forwarded-for": UNLISTED_CALLBACK_IP,
					},
					body: JSON.stringify(callbackBody),
				}),
			);
			expect(forbiddenResponse.status).toBe(403);
			expect(
				(
					await sdk.splits.payouts.retrieve({
						splitPayoutId: createdPayout.id,
					})
				).status,
			).toBe("processing");

			const settledResponse = await billing.handler(
				new Request(dispatched.resultUrl, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-forwarded-for": ALLOWED_CALLBACK_IP,
					},
					body: JSON.stringify(callbackBody),
				}),
			);
			expect(settledResponse.status).toBe(200);

			const settledPayout = await sdk.splits.payouts.retrieve({
				splitPayoutId: createdPayout.id,
			});
			expect(settledPayout.status).toBe("succeeded");
			expect(settledPayout.providerTransactionId).toBe("RKTQDM7W6S");
			expect(settledPayout.completedAt).not.toBeNull();

			const finalBalance = await sdk.splits.balances.retrieve({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			});
			expect(finalBalance).toEqual({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				pending: 0,
				available: 0,
				reserved: 0,
				paidTotal: 7000,
			});

			const listedPayouts = await sdk.splits.payouts.list({
				recipientId: recipient.id,
				status: "succeeded",
			});
			expect(listedPayouts.data).toHaveLength(1);
			expect(listedPayouts.data[0]?.id).toBe(createdPayout.id);

			const reconciledSettled = await sdk.splits.payouts.reconcile({
				splitPayoutId: createdPayout.id,
			});
			expect(reconciledSettled.action).toBe("already_settled");

			await appendLedgerEntry(context.adapter, {
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				kind: "allocation_credit",
				amount: 5000,
				idempotencyKey: "alloc:pg:resolve-check",
			});
			const stuckPayout = await sdk.splits.payouts.create({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				amount: 5000,
				idempotencyKey: "e2e-resolve-1",
			});
			const resolvedFailed = await sdk.splits.payouts.resolve({
				splitPayoutId: stuckPayout.id,
				outcome: "failed",
				failureCode: "OPERATOR_RELEASED",
				retryable: false,
			});
			expect(resolvedFailed).toMatchObject({
				id: stuckPayout.id,
				status: "failed",
				failureCode: "OPERATOR_RELEASED",
				retryable: false,
			});
			const balanceAfterResolve = await sdk.splits.balances.retrieve({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
			});
			expect(balanceAfterResolve).toEqual({
				recipientId: recipient.id,
				currency: DEFAULT_CURRENCY,
				pending: 0,
				available: 5000,
				reserved: 0,
				paidTotal: 7000,
			});

			const updatedRecipient = await sdk.splits.recipients.update({
				recipientId: recipient.id,
				name: "Northwind Creative Studio",
			});
			expect(updatedRecipient.name).toBe("Northwind Creative Studio");

			const pausedRecipient = await sdk.splits.recipients.pause({
				recipientId: recipient.id,
			});
			expect(pausedRecipient.status).toBe("paused");

			const resumedRecipient = await sdk.splits.recipients.resume({
				recipientId: recipient.id,
			});
			expect(resumedRecipient.status).toBe("active");

			const listedRecipients = await sdk.splits.recipients.list({
				externalId: "studio-001",
			});
			expect(listedRecipients.data).toHaveLength(1);

			const retrievedRule = await sdk.splits.rules.retrieve({
				ruleId: rule.id,
			});
			expect(retrievedRule.id).toBe(rule.id);

			const archivedRule = await sdk.splits.rules.archive({
				ruleId: rule.id,
			});
			expect(archivedRule.active).toBe(false);

			const activeRules = await sdk.splits.rules.list({ active: true });
			expect(activeRules.data).toHaveLength(0);
		}, 60_000);
		const fixture = async (
			name: string,
			settings: {
				instant?: boolean;
				delay?: number;
				unpaidOnly?: boolean;
			} = {},
		) => {
			// SAFETY: the integration harness registers the splits plugin.
			const sdk = (billing as typeof billing & { splits: SplitsClient }).splits;
			const plugin = context.plugins.find((p) => p.id === "splits")!;
			const ctx = plugin.pluginContext;
			const queue = plugin.jobQueue!;
			const adapter = context.internalAdapter;
			const currency = DEFAULT_CURRENCY;
			const recipient = await sdk.recipients.create({
				name,
				mode: settings.instant ? "instant" : "manual",
				destination: { type: "mobile_money", phoneNumber: "0712345678" },
			});
			const recipientId = recipient.id;
			const customer = await adapter.createCustomer({
				email: name + "@example.com",
				first_name: "Split",
				last_name: "Test",
			});
			const payment = async (invoiceId?: string) => {
				const input: Parameters<typeof adapter.createPaymentIntent>[0] = {
					amount: 10000,
					currency,
					customer_id: customer.id,
					phone_number: "+254700000001",
				};
				if (invoiceId) input.invoice_id = invoiceId;
				const intent = await adapter.createPaymentIntent(input);
				const paid = await adapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
				);
				if (!paid) throw Error("Could not settle fixture payment");
				return intent.id;
			};
			const sale = async () => {
				const paymentIntentId = await payment();
				await sdk.rules.create({
					scope: { type: "payment_intent", paymentIntentId },
					currency,
					base: "gross",
					refundPolicy: settings.unpaidOnly ? "unpaid_only" : "carry_negative",
					releaseDelayHours: settings.delay ?? 0,
					shares: [{ recipientId, basisPoints: 7000 }],
				});
				return paymentIntentId;
			};
			const paymentIntentId = await sale();
			const pay = async (id = paymentIntentId) =>
				plugin.plugin.hooks!.onPaymentSucceeded!({ paymentIntentId: id }, ctx);
			const refund = async (amount: number) => {
				const row = await adapter.createRefund({
					payment_intent_id: paymentIntentId,
					customer_id: customer.id,
					amount,
					currency,
					provider: "daraja",
					external_reversal: {
						provider_reference: crypto.randomUUID(),
						reversed_at: new Date(),
					},
				});
				const refund = await adapter.findRefundById(row.id);
				if (refund?.status !== RefundStatus.SUCCEEDED)
					throw Error("Could not settle fixture refund");
				return {
					id: row.id,
					apply: async () =>
						plugin.plugin.hooks!.onRefundSucceeded!(
							{ refundId: row.id, refund, invoice: null, customer },
							ctx,
						),
				};
			};
			const balance = () => sdk.balances.retrieve({ recipientId, currency });
			const sweep = () => releaseDuePendingSplits(ctx, resolveSplitsOptions());
			return {
				sdk,
				recipientId,
				currency,
				customer,
				adapter,
				ctx,
				queue,
				paymentIntentId,
				sale,
				payment,
				pay,
				refund,
				balance,
				sweep,
			};
		};

		test("partial refunds clear the full credit exactly once even when delivered concurrently", async () => {
			const f = await fixture("fractional");
			await Promise.all(Array.from({ length: 5 }, () => f.pay()));
			expect((await f.balance()).available).toBe(7000);
			const parts = [
				await f.refund(3333),
				await f.refund(3333),
				await f.refund(3334),
			];
			await Promise.all([...parts, ...parts].map((p) => p.apply()));
			expect((await f.balance()).available).toBe(0);
		});

		test("a refund received before the allocation prevents an instant payout", async () => {
			const f = await fixture("early", { instant: true });
			const refund = await f.refund(10000);
			await refund.apply();
			await f.pay();
			await refund.apply();
			expect(await f.balance()).toMatchObject({
				available: 0,
				reserved: 0,
				paidTotal: 0,
			});
			expect(
				await f.queue.getJob(
					`split-instant-${f.paymentIntentId}-${f.recipientId}`,
				),
			).toBeFalsy();
		});

		test("unpaid_only remembers zero offsets when a later sale adds funds", async () => {
			const f = await fixture("unpaid", { unpaidOnly: true });
			await f.pay();
			const { recipientId, currency } = f;
			await f.queue.pause();
			try {
				const payout = await f.sdk.payouts.create({ recipientId, currency });
				await f.sdk.payouts.resolve({
					splitPayoutId: payout.id,
					outcome: "succeeded",
					providerTransactionId: "CONFIRMED",
				});
				const refund = await f.refund(10000);
				await refund.apply();
				expect((await f.balance()).available).toBe(0);
				await f.pay(await f.sale());
				await refund.apply();
				expect(await f.balance()).toMatchObject({
					available: 7000,
					paidTotal: 7000,
				});
			} finally {
				await f.queue.resume();
			}
		});

		test("a repeated payout key distinguishes an explicit amount from a balance withdrawal", async () => {
			const f = await fixture("amount");
			await f.pay();
			const args = {
				recipientId: f.recipientId,
				currency: f.currency,
				idempotencyKey: "payout-amount",
			};
			await f.queue.pause();
			try {
				const first = await f.sdk.payouts.create({ ...args, amount: 2000 });
				expect((await f.sdk.payouts.create({ ...args, amount: 2000 })).id).toBe(
					first.id,
				);
				await expect(f.sdk.payouts.create(args)).rejects.toThrow(
					/different split payout request/,
				);
				expect((await f.balance()).reserved).toBe(2000);
				const balanceArgs = { ...args, idempotencyKey: "balance-amount" };
				const all = await f.sdk.payouts.create(balanceArgs);
				expect(all.grossAmount).toBe(5000);
				await expect(
					f.sdk.payouts.create({ ...balanceArgs, amount: 5000 }),
				).rejects.toThrow(/different split payout request/);
				expect(
					await f.adapter.findEventByIdempotencyKey(
						"split.payout.created:" + first.id,
					),
				).toBeNull();
			} finally {
				await f.queue.resume();
			}
		});

		test("a fixed account rule applies once to an invoice with two unmatched lines", async () => {
			const f = await fixture("account");
			const { recipientId, currency, customer, adapter } = f;
			const invoice = await adapter.createInvoice({
				customer_id: customer.id,
				currency,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			for (const description of ["First", "Second"])
				await adapter.createInvoiceItem({
					invoice_id: invoice.id,
					description,
					quantity: 1,
					unit_amount: 5000,
					currency,
				});
			const rule = await f.sdk.rules.create({
				scope: { type: "account" },
				currency,
				base: "gross",
				shares: [{ recipientId, fixedAmount: 1000 }],
			});
			try {
				await f.pay(await f.payment(invoice.id));
				expect((await f.balance()).available).toBe(1000);
			} finally {
				await f.sdk.rules.archive({ ruleId: rule.id });
			}
		});

		for (const delay of [0, 2]) {
			test(`missed instant payout after a ${delay}h hold recovers through the sweep`, async () => {
				const f = await fixture("missed" + delay, { instant: true, delay });
				const { queue, paymentIntentId, recipientId } = f;
				await queue.pause();
				const add = queue.add;
				try {
					if (delay) await f.pay();
					const run = () =>
						delay
							? f.sdk.balances.releasePending({ paymentIntentId, recipientId })
							: f.pay();
					queue.add = async () => {
						throw Error("queue offline");
					};
					await expect(run()).rejects.toThrow("queue offline");
					queue.add = add;
					expect((await f.balance()).available).toBe(7000);
					await f.sweep();
					await run();
					await f.sweep();
					const jobs = await queue.getJobs(["waiting", "delayed"]);
					expect(
						jobs.filter(
							(j) =>
								j.name === "initiateInstantPayout" &&
								j.data.recipientId === recipientId,
						),
					).toHaveLength(1);
				} finally {
					queue.add = add;
					await queue.resume();
				}
			});
		}

		test("event outages recover by replay and sweep without duplicate ledger entries", async () => {
			const f = await fixture("publish");
			const { events } = f.ctx;
			const emit = events.emit;
			const outage = async (fn: () => Promise<void>) => {
				events.emit = async () => {
					throw Error("event offline");
				};
				try {
					await expect(fn()).rejects.toThrow("event offline");
				} finally {
					events.emit = emit;
				}
			};
			await outage(f.pay);
			await f.pay();
			expect(
				await f.adapter.findEventByIdempotencyKey(
					"split.allocated:" + f.paymentIntentId,
				),
			).toBeTruthy();
			const refund = await f.refund(5000);
			await outage(refund.apply);
			await f.sweep();
			await refund.apply();
			expect(
				await f.adapter.findEventByIdempotencyKey(
					"split.refund_offset:" + refund.id,
				),
			).toBeTruthy();
			expect((await f.balance()).available).toBe(3500);
		});
	},
);
