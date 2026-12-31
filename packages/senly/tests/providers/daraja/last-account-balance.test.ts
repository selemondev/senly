import { formatDarajaTimestamp } from "@senly/provider/daraja/protocol";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import * as z from "zod";

import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import {
	latestProviderBalance,
	requestProviderBalance,
} from "@/core/payments/account-balance";
import {
	configuredCallbacks,
	readConfiguredBalance,
	replayConfiguredEvent,
} from "@/core/payments/inbound/configured";
import { sealSecret } from "@/core/security/secret-box";
import type { PaymentContext } from "@/core/types/context";
import { createDarajaRegistry, darajaFixtureEnv } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestDatabase,
	integrationUnavailableReason,
	type TestDatabase,
} from "@/test-support/pg-harness";

const requestSchema = z.object({
	ResultURL: z.url(),
	QueueTimeOutURL: z.url(),
});
const account = "Utility Account|KES|1500.00|1500.00|0.00|0.00";
const working = "Working Account|KES|20.00|20.00|0.00|0.00";
const overdrawn = "Charges Paid Account|KES|-10.00|-10.00|0.00|0.00";

async function balanceRequest(database: TestDatabase) {
	const env = darajaFixtureEnv();
	const urls: URL[] = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({
				access_token: "local-test-token",
				expires_in: 3600,
			});
		if (!url.endsWith("/mpesa/accountbalance/v1/query"))
			throw new Error("Unexpected payment request");
		const body = requestSchema.parse(JSON.parse(String(init.body)));
		urls.push(new URL(body.ResultURL));
		return Response.json({
			ResponseCode: "0",
			ResponseDescription: "Accepted",
			ConversationID: "AG_1",
			OriginatorConversationID: "oc-1",
		});
	});
	const paymentRegistry = await createDarajaRegistry(env);
	const registry = paymentRegistry.configured;
	if (!registry) throw new Error("Missing payment registry");
	const secret = "local-balance-integration-store-secret";
	const ctx = partialFake<PaymentContext>({
		adapter: database.adapter,
		internalAdapter: createInternalAdapter(database.adapter, {
			instanceSecret: secret,
			paymentRegistry: () => paymentRegistry,
		}),
		paymentRegistry,
		options: { trustedIpHeaders: ["x-real-ip"], rateLimit: { enabled: false } },
		logger: { warn() {} },
		secret,
	});
	const ack = await requestProviderBalance(ctx, "daraja");
	expect(ack.conversation_id).toBe("AG_1");
	const [first] = urls;
	if (!first) throw new Error("Missing callback URL");
	const url = first;
	const receivedAt = new Date();
	function callback(
		input: {
			accounts?: string;
			at?: number;
			type?: number;
			code?: number;
			url?: URL;
			source?: string;
		} = {},
	) {
		return new Request(input.url ?? url, {
			method: "POST",
			headers: {
				"x-real-ip": input.source ?? "203.0.113.8",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				Result: {
					ResultType: input.type ?? 0,
					ResultCode: input.code ?? 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: "oc-1",
					ConversationID: "AG_1",
					TransactionID: "QBL0000000",
					ResultParameters: {
						ResultParameter: [
							{ Key: "AccountBalance", Value: input.accounts ?? account },
							{
								Key: "BOCompletedTime",
								Value: Number(
									formatDarajaTimestamp(input.at ?? receivedAt.getTime()),
								),
							},
						],
					},
				},
			}),
		});
	}
	return {
		ctx,
		callback,
		url,
		receivedAt,
		registry,
		handle: configuredCallbacks(registry),
	};
}

afterEach(() => vi.unstubAllGlobals());

describe.skipIf(integrationUnavailableReason() !== null)(
	"last known provider balance",
	() => {
		let database: TestDatabase;
		let fixture: Awaited<ReturnType<typeof balanceRequest>>;
		beforeAll(async () => {
			database = await createTestDatabase();
		}, 60000);
		beforeEach(async () => {
			await database.reset();
			fixture = await balanceRequest(database);
		});
		afterEach(async () => {
			await fixture?.registry.shutdown();
		});
		afterAll(async () => {
			await database?.teardown();
		});
		test.each([
			{ name: "an unsigned URL", query: "" },
			{ name: "a forged callback token", query: "?t=invalid" },
		])("rejects $name before accepting a balance", async ({ query }) => {
			const { ctx, url, callback, handle } = fixture;
			url.search = query;
			expect((await handle(ctx, callback({ url })))?.status).toBe(403);
		});
		const latest = () => latestProviderBalance(fixture.ctx, "daraja");
		async function deliver(input: Parameters<typeof fixture.callback>[0]) {
			const response = await fixture.handle(
				fixture.ctx,
				fixture.callback(input),
			);
			return response?.status;
		}
		test("persists available minor units by account and currency with the provider completion time", async () => {
			expect(await latest()).toMatchObject({ accounts: [], read_at: null });
			const accounts = [account, working, overdrawn].join("&");
			expect(await deliver({ accounts })).toBe(200);
			expect(await deliver({ accounts })).toBe(200);
			expect(await latest()).toMatchObject({
				app: "daraja",
				read_at: expect.any(Number),
				completed_at: Math.floor(fixture.receivedAt.getTime() / 1000),
				accounts: [
					{ name: "Charges Paid Account", currency: "KES", available: -1000 },
					{ name: "Utility Account", currency: "KES", available: 150000 },
					{ name: "Working Account", currency: "KES", available: 2000 },
				],
			});
		});
		test.each([
			{ name: "an interim result", type: 1 },
			{ name: "an unsuccessful request", code: 2001 },
			{ name: "a future result", at: Date.now() + 86400000 },
			{ name: "an expired observation", at: Date.now() - 86401000 },
		])("ignores $name", async (input) => {
			expect(await deliver(input)).toBe(200);
			expect(await latest()).toMatchObject({ accounts: [] });
		});
		test.each([
			{ name: "a duplicate account", accounts: account + "&" + account },
			{
				name: "an unregistered currency",
				accounts: account.replace("KES", "ZZZ"),
			},
			{ name: "a damaged row", accounts: account + "&broken" },
		])("rejects an entire report containing $name", async ({ accounts }) => {
			expect(await deliver({ accounts })).toBe(403);
			expect(await latest()).toMatchObject({ accounts: [] });
		});
		test("a conflicting replay cannot replace an accepted balance", async () => {
			expect(await deliver({})).toBe(200);
			expect(await deliver({ accounts: working })).toBe(409);
			expect(await latest()).toMatchObject({
				accounts: [
					{ name: "Utility Account", currency: "KES", available: 150000 },
				],
			});
		});
		test("a legacy callback without confirmation evidence cannot set a balance", async () => {
			const { ctx, registry } = fixture;
			const source = registry.balanceSources[0]!;
			const payload = JSON.stringify({
				source,
				route: "balance",
				reference: "legacy",
				eventId: "before-upgrade",
				evidence: null,
				facts: [
					{
						kind: "balance",
						account: source.account,
						name: "Utility Account",
						asOf: new Date(Date.now() - 1000),
						money: { amount: 12345, currency: "KES" },
					},
				],
			});
			await replayConfiguredEvent(
				{ ...ctx, serving: { ...ctx.serving, status: "ready" } },
				sealSecret(payload, ctx.secret, "callback-intake"),
			);
			expect(await latest()).toMatchObject({ accounts: [] });
		});
		test("funding uses the report time when confirmation predates the freshness window", async () => {
			await database.pool.query(
				"UPDATE provider_event_records SET created_at = now() - interval '20 minutes' WHERE event_type = 'provider.request.balance'",
			);
			expect(await deliver({})).toBe(200);
			const source = fixture.registry.balanceSources[0]!;
			expect(
				await readConfiguredBalance(fixture.ctx, source, {
					name: "Utility Account",
					currency: "KES",
					maxAgeMs: 15 * 60000,
				}),
			).toMatchObject({ accounts: [{ currency: "KES", available: 150000 }] });
		});
		test("finds the matching request and report past the first database page", async () => {
			expect(await deliver({})).toBe(200);
			await database.pool.query(
				`insert into provider_event_records (
					id, provider, provider_account_id, event_id, event_type, raw_payload, payload_hash, status
				)
				select ('00000000-0000-0000-0000-' || lpad((row_number() over ())::text, 12, '0'))::uuid,
					provider, provider_account_id, event_id || '-' || n, event_type, raw_payload, payload_hash, status
				from provider_event_records cross join generate_series(1, 500) as n
				where provider = 'daraja'`,
			);
			await fixture.registry.shutdown();
			fixture = await balanceRequest(database);
			expect(await deliver({ accounts: working })).toBe(200);
			expect(await latest()).toMatchObject({
				accounts: expect.arrayContaining([
					{ name: "Working Account", currency: "KES", available: 2000 },
				]),
			});
		});
		test.each(["provider.balance", "provider.request.balance"])(
			"rejects a modified stored %s record",
			async (type) => {
				expect(await deliver({})).toBe(200);
				await database.pool.query(
					"UPDATE provider_event_records SET payload_hash = repeat('0', 64) WHERE provider = 'daraja' AND event_type = $1",
					[type],
				);
				await expect(latest()).rejects.toThrow("integrity check failed");
			},
		);
		test("a different merchant account cannot read the previous account's report", async () => {
			expect(await deliver({})).toBe(200);
			const other = await createDarajaRegistry({
				...darajaFixtureEnv(),
				DARAJA_BUSINESS_SHORT_CODE: "600001",
			});
			try {
				expect(
					await latestProviderBalance(
						{ ...fixture.ctx, paymentRegistry: other },
						"daraja",
					),
				).toMatchObject({ accounts: [] });
			} finally {
				await other.configured?.shutdown();
			}
		});
	},
);
