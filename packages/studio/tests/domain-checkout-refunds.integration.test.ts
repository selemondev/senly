import { definePaymentProvider } from "@senly/provider";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { createSenly } from "@/core/init";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import { buy } from "@/test-support/hosted-checkout";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

import { paymentIntentListQuerySchema } from "../src/lanes/domain/contract";
import {
	readPaymentIntentDetail,
	readPaymentIntents,
	readRefundDetail,
	readRefundTarget,
} from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
describe.skipIf(skip !== null)("Studio refunds for provider checkout", () => {
	let database: TestDatabase;
	let redis: TestRedis;
	let client: Redis;
	beforeAll(async () => {
		[database, redis] = await Promise.all([
			createTestDatabase(),
			createTestRedis(),
		]);
		client = new Redis({ host: redis.host, port: redis.port });
	}, 180000);
	afterAll(async () => {
		client?.disconnect();
		await Promise.allSettled([database?.teardown(), redis?.teardown()]);
	});
	afterEach(async () => {
		await closeRunningSenly();
		vi.unstubAllEnvs();
	});

	it.each([
		{ first: "card", paid: "bank", refundable: undefined, allowed: false },
		{ first: "bank", paid: "card", refundable: undefined, allowed: true },
		{ first: "card", paid: "card", refundable: false, allowed: false },
	] as const)(
		"uses the verified $paid payment when the first option is $first",
		async ({ first, paid, refundable, allowed }) => {
			await database.reset();
			vi.stubEnv("NODE_ENV", "development");
			vi.stubEnv("SENLY_STUDIO", "1");
			vi.stubEnv("SENLY_SECRET", "studio-grouped-checkout-refund-test-secret");
			let offline = false;
			const provider = definePaymentProvider({
				id: "gateway",
				name: "Gateway",
				version: 1,
				methods: {
					card: {
						type: "card",
						name: "Card",
						flow: "HOSTED",
						currencies: ["KES"],
					},
					bank: {
						type: "bank",
						name: "Bank",
						flow: "HOSTED",
						currencies: ["KES"],
						refundable: false,
					},
				},
				create() {
					return {
						account: "shop",
						collect: {
							async send() {
								return {
									type: "started",
									providerReference: "ref1",
									nextAction: { type: "redirect", url: "https://pay.example" },
								};
							},
							async query({ reference }) {
								if (offline) throw new Error("Unexpected provider call");
								return {
									status: "succeeded",
									transactionId: "tx1",
									occurredAt: new Date(),
									reference,
									account: "shop",
									providerReference: "ref1",
									channel: paid,
									refundable,
									money: { amount: 702, currency: "KES" },
								};
							},
						},
						refund: {
							async send() {
								throw new Error("Unexpected refund dispatch");
							},
							async query() {
								throw new Error("Unexpected refund query");
							},
						},
					};
				},
			});
			const billing = createSenly<SenlyOptions>({
				version: "2026-12-27",
				baseURL: "https://merchant.example",
				basePath: "/billing",
				trustSocketAddress: true,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				providers: [
					provider({
						channel: first === "card" ? ["card", "bank"] : ["bank", "card"],
						checkout: { experience: "provider" },
					}),
				],
				telemetry: { enabled: false },
			});
			const p = await buy(billing, "gateway", "KES");
			await p.pay();
			await p.check();
			const { payment_intent_id: id } =
				await billing.checkout.sessions.retrieve({ id: p.id });
			if (!id) throw new Error("Expected a paid checkout");
			offline = true;
			const ctx = p.ctx;
			const list = await readPaymentIntents(
				ctx,
				paymentIntentListQuerySchema.parse({}),
			);
			expect(list.data.find((row) => row.id === id)?.supportsRefunds).toBe(
				allowed,
			);
			const detail = await readPaymentIntentDetail(ctx, id);
			expect(detail.intent.status).toBe("SUCCEEDED");
			expect(detail.intent.supportsRefunds).toBe(allowed);
			const target = await readRefundTarget(ctx, id);
			expect(target).toEqual(detail.refundTarget);
			if (!allowed) {
				expect(target).toBeNull();
				return;
			}
			expect(target).toMatchObject({
				network: "card",
				networkName: "Card",
				refundable: 702,
			});
			const refund = await billing.refunds.create(
				{ payment_intent_id: id },
				{ idempotencyKey: "return-order" },
			);
			expect((await readRefundDetail(ctx, refund.id)).refund).toMatchObject({
				network: "card",
				supportedMode: "provider",
			});
			await database.pool.query(
				"update provider_event_records set payload_hash='invalid' where event_type='provider.payment'",
			);
			expect((await readPaymentIntentDetail(ctx, id)).refundTarget).toBeNull();
			expect(
				(await readRefundDetail(ctx, refund.id)).refund.supportedMode,
			).toBeNull();
		},
		60000,
	);
});
