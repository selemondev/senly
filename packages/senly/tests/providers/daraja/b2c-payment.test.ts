import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { formatDarajaTimestamp } from "@senly/provider/daraja/protocol";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import * as z from "zod";

import { createSenly } from "@/core/init";
import {
	handlePayoutCheck,
	handlePayoutSend,
} from "@/core/queue/workers/neutral-payouts";
import type { SenlyOptions } from "@/core/types/init";
import type { JsonValue } from "@/core/utils/metadata";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import {
	createTestDatabase,
	type TestDatabase,
} from "@/test-support/pg-harness";
import { createTestRedis, type TestRedis } from "@/test-support/redis-harness";

const request = z.object({
	OriginatorConversationID: z.string(),
	ResultURL: z.url(),
	QueueTimeOutURL: z.url(),
	PartyB: z.string(),
	Amount: z.number(),
});
type Sent = z.infer<typeof request>;
const conversation = "AG_20191219_00005797af5d7d75f652";
function completed(reference: string, available = "123.45") {
	const completedAt = formatDarajaTimestamp(Date.now() - 1000).replace(
		/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/,
		"$3.$2.$1 $4:$5:$6",
	);
	return {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: reference,
		ConversationID: conversation,
		TransactionID: "NLJ7RT61SV",
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionAmount", Value: 10 },
				{ Key: "TransactionReceipt", Value: "NLJ7RT61SV" },
				{ Key: "ReceiverPartyPublicName", Value: "254708374149 - John Doe" },
				{ Key: "TransactionCompletedDateTime", Value: completedAt },
				{ Key: "B2CUtilityAccountAvailableFunds", Value: available },
			],
		},
	};
}

describe("Daraja B2C payouts through the registered callback", () => {
	setDefaultTimeout(60_000);
	let db: TestDatabase;
	let redis: TestRedis;
	let client: Redis;
	let billing: ReturnType<typeof createSenly<SenlyOptions>>;
	const latest = () =>
		billing.$api.latestAccountBalance({ query: { app: "mobile" } });
	const successes = async () =>
		(await db.pool.query("select id from events where type='payout.succeeded'"))
			.rowCount;
	const sends: Sent[] = [];
	let beforeAck: (sent: Sent) => Promise<void>;

	beforeAll(async () => {
		db = await createTestDatabase();
		redis = await createTestRedis();
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_SECRET", randomUUID() + randomUUID());
		vi.stubEnv("SENLY_STUDIO", "1");
		vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
			if (
				init.method === "GET" &&
				url.startsWith("https://sandbox.safaricom.co.ke/oauth/")
			)
				return Response.json({ access_token: "token", expires_in: 3599 });
			if (url !== "https://sandbox.safaricom.co.ke/mpesa/b2c/v3/paymentrequest")
				throw new Error("Unexpected provider request");
			const sent = request.parse(JSON.parse(String(init.body)));
			sends.push(sent);
			await beforeAck(sent);
			return Response.json({
				OriginatorConversationID: sent.OriginatorConversationID,
				ConversationID: sends.length === 1 ? conversation : "AG_other_payout",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			});
		});
		billing = createSenly<SenlyOptions>({
			version: DEFAULT_VERSION,
			baseURL: "https://merchant.example",
			trustSocketAddress: true,
			mode: "test",
			database: () => db.adapter,
			redis: ioRedisAdapter({ client }),
			providers: {
				mobile: testDarajaProvider({
					...darajaFixtureEnv(),
					DARAJA_B2C_INITIATOR_NAME: "sender",
					DARAJA_B2C_SECURITY_CREDENTIAL: "test-credential",
				}),
			},
			telemetry: { enabled: false },
		});
		await billing.$context;
	}, 180_000);

	beforeEach(async () => {
		await db.reset();
		sends.length = 0;
		beforeAck = async () => {};
	});
	afterAll(async () => {
		try {
			await billing?.close();
		} finally {
			client?.disconnect();
			vi.unstubAllGlobals();
			vi.unstubAllEnvs();
			await Promise.all([db?.teardown(), redis?.teardown()]);
		}
	});

	async function start(phone = "+254708374149") {
		const context = await billing.$context;
		const deps = {
			context,
			internalAdapter: context.internalAdapter,
			adapter: context.adapter,
			apiVersion: DEFAULT_VERSION,
		} as const;
		const customer = await billing.customers.create({
			first_name: "Amina",
			last_name: "Kamau",
			email: randomUUID() + "@example.com",
			phone_number: phone,
		});
		const payout = await billing.payouts.create(
			{
				customer_id: customer.id,
				amount: 1000,
				currency: "KES",
				from_balance: false,
			},
			{ idempotencyKey: randomUUID() },
		);
		const { id, originator_conversation_id: reference } = payout;
		await billing.payouts.process({ id });
		return {
			reference,
			send: () => handlePayoutSend({ payout_id: id }, deps),
			read: () => billing.payouts.retrieve({ id }),
			check: () => handlePayoutCheck({ payout_id: id, attempt: 0 }, deps),
		};
	}

	async function post(url: string, body: JsonValue) {
		const response = await billing.handler(
			new Request(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			{ remoteAddress: "203.0.113.8" },
		);
		return response.status;
	}

	test("persists a result delivered before the acknowledgement and settles replayed proof once", async () => {
		const payout = await start();
		const body = { Result: completed(payout.reference) };
		let earlyStatus = 0;
		beforeAck = async (sent) => {
			earlyStatus = await post(sent.ResultURL, body);
		};
		await Promise.all([payout.send(), payout.send()]);
		expect(earlyStatus).toBe(200);
		expect(sends).toMatchObject([
			{
				OriginatorConversationID: payout.reference,
				Amount: 10,
				PartyB: "254708374149",
			},
		]);
		expect(await payout.read()).toMatchObject({
			status: "PROCESSING",
			conversation_id: conversation,
		});
		expect(await latest()).toMatchObject({ accounts: [], read_at: null });
		await payout.check();
		expect(await payout.read()).toMatchObject({
			status: "SUCCEEDED",
			provider: "mobile",
			provider_reference: "NLJ7RT61SV",
			amount: 1000,
			currency: "KES",
		});
		expect(await latest()).toMatchObject({
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 12345 },
			],
		});
		expect(await post(sends[0]!.ResultURL, body)).toBe(200);
		await payout.check();
		expect(await successes()).toBe(1);
	});

	test("a failed callback update rolls back the payout and its balance until retry", async () => {
		const payout = await start();
		await payout.send();
		expect(
			await post(sends[0]!.ResultURL, { Result: completed(payout.reference) }),
		).toBe(200);
		const { rows } = await db.pool.query<{ id: string }>(
			"select id from provider_event_records where provider = 'mobile' and status = 'processing'",
		);
		const { internalAdapter } = await billing.$context;
		const update = internalAdapter.updateProviderEventRecord;
		const write = vi
			.spyOn(internalAdapter, "updateProviderEventRecord")
			.mockImplementation(async (id, patch) => {
				const record = await update(id, patch);
				if (id === rows[0]?.id) throw new Error("callback write failed");
				return record;
			});
		try {
			await expect(payout.check()).rejects.toThrow("callback write failed");
		} finally {
			write.mockRestore();
		}
		expect(await payout.read()).toMatchObject({
			status: "PROCESSING",
			provider_reference: null,
		});
		expect(await latest()).toMatchObject({ accounts: [], read_at: null });
		expect(await successes()).toBe(0);
		await payout.check();
		expect(await successes()).toBe(1);
		expect(await payout.read()).toMatchObject({
			status: "SUCCEEDED",
			provider_reference: "NLJ7RT61SV",
		});
		expect(await latest()).toMatchObject({
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 12345 },
			],
		});
	});

	test("a failed claim cannot send funds", async () => {
		const payout = await start();
		const { internalAdapter } = await billing.$context;
		const claim = vi
			.spyOn(internalAdapter, "updatePayout")
			.mockRejectedValueOnce(new Error("cannot save the claim"));
		try {
			await expect(payout.send()).rejects.toThrow("cannot save the claim");
		} finally {
			claim.mockRestore();
		}
		expect(sends).toHaveLength(0);
		await payout.send();
		expect(sends).toHaveLength(1);
	});

	test("a lost acknowledgement keeps the payout reserved even after a signed result", async () => {
		const payout = await start();
		beforeAck = async () => {
			throw new Error("socket hang up");
		};
		expect(await payout.send()).toMatchObject({ status: "outcome_unknown" });
		expect(
			await post(sends[0]!.ResultURL, { Result: completed(payout.reference) }),
		).toBe(200);
		await payout.check();
		await payout.send();
		expect(sends).toHaveLength(1);
		expect(await payout.read()).toMatchObject({
			status: "PROCESSING",
			conversation_id: null,
			originator_conversation_id: payout.reference,
		});
		expect(await latest()).toMatchObject({ accounts: [], read_at: null });
	});

	test("records a timeout and an interim result once each and keeps different payouts separate", async () => {
		const payout = await start();
		await payout.send();
		const { ResultURL, QueueTimeOutURL } = sends[0]!;
		const timeout = { OriginatorConversationID: payout.reference };
		expect(await post(QueueTimeOutURL, timeout)).toBe(200);
		expect(await post(QueueTimeOutURL, timeout)).toBe(200);
		expect(
			await post(ResultURL, {
				Result: { ...completed(payout.reference), ResultType: "1" },
			}),
		).toBe(200);
		await payout.check();
		expect(await payout.read()).toMatchObject({
			status: "PROCESSING",
			provider_reference: null,
		});
		const records = async () =>
			(
				await db.pool.query(
					"select status from provider_event_records where provider='mobile'",
				)
			).rows;
		expect(await records()).toEqual([
			{ status: "ignored" },
			{ status: "ignored" },
		]);

		const other = await start("+254708374150");
		await other.send();
		expect(
			await post(sends[1]!.QueueTimeOutURL, {
				OriginatorConversationID: other.reference,
			}),
		).toBe(200);
		await other.check();
		expect(await other.read()).toMatchObject({
			status: "PROCESSING",
			provider_reference: null,
		});
		expect(await records()).toEqual([
			{ status: "ignored" },
			{ status: "ignored" },
			{ status: "ignored" },
		]);
		expect(await successes()).toBe(0);
	});

	test("an unissued ID and a different conversation cannot settle the payout or supply its balance", async () => {
		const payout = await start();
		await payout.send();
		const { ResultURL } = sends[0]!;
		const result = completed(payout.reference);
		expect(await post(ResultURL, { Result: completed("unissued") })).toBe(403);
		expect(
			await post(ResultURL, {
				Result: {
					...completed(payout.reference, "999.99"),
					ConversationID: "AG_other",
				},
			}),
		).toBe(200);
		await payout.check();
		expect(await payout.read()).toMatchObject({
			status: "PROCESSING",
			provider_reference: null,
		});
		expect(await latest()).toMatchObject({ accounts: [], read_at: null });
		expect(await post(ResultURL, { Result: result })).toBe(200);
		await payout.check();
		expect(await latest()).toMatchObject({
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 12345 },
			],
		});
		expect(await payout.read()).toMatchObject({
			status: "SUCCEEDED",
			provider_reference: "NLJ7RT61SV",
		});
	});
});
