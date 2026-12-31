import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { expect, vi } from "vitest";

import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import type { Violation } from "@/core/invariants";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import * as webhookRequest from "@/core/queue/workers/webhook-request";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { darajaFixtureEnv, testDarajaProvider } from "@/test-support/daraja";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";
import { answerSafaricom, callsSafaricomApi } from "@/test-support/safaricom";

export const testClockUnavailable = (): string | null =>
	integrationUnavailableReason() ?? redisUnavailableReason();

export const BASE_URL = "https://merchant.example";
export const WEBHOOK_URL = "https://example.com/senly-test-webhooks";
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";

export type JsonObject = Record<string, JsonRecordValue>;

export type WebhookHit = {
	type: string;
	body: JsonObject;
};

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string | undefined>;

export type ApiResult<T = JsonObject> = {
	status: number;
	json: T;
	contentType: string | null;
};

export type CustomerResponse = {
	id: string;
	email: string;
	phone_number: string | null;
	test_clock_id: string | null;
};

export type EventRow = {
	id: string;
	type: string;
	data: JsonObject;
	object_type: string | null;
	object_id: string | null;
	created_at: Date;
};

export interface TestClockApp {
	senly: Payment<SenlyOptions>;
	context: PaymentContext;
	database: TestDatabase;
	// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
	request: <T = JsonObject>(
		method: string,
		path: string,
		body?: unknown,
		idempotencyKey?: string | null,
	) => Promise<ApiResult<T>>;
	clock: (name?: string, at?: Date) => Promise<TestClockResponse>;
	customer: (clockId: string, phone: string) => Promise<CustomerResponse>;
	advance: (clockId: string, to: Date) => Promise<TestClockResponse>;
	waitFor: <T>(
		read: () => Promise<T>,
		done: (value: T) => boolean,
		timeout?: number,
	) => Promise<T>;
	events: (type?: string) => Promise<EventRow[]>;
	ledgerViolations: () => Promise<Violation[]>;
	ledgerBalanced: () => Promise<boolean>;
	safaricomCalls: () => unknown[][];
	webhooks: () => WebhookHit[];
	teardown: () => Promise<void>;
}

const toUnix = (at: Date) => Math.floor(at.getTime() / 1000);

export const testClockEmail: NonNullable<SenlyOptions["email"]> = {
	provider: "test",
	async send({ to }) {
		return { provider: "test", accepted: [to].flat() };
	},
};

export const createTestClockApp = async ({
	binding = "adapter",
	providers,
	baseURL = BASE_URL,
	email = testClockEmail,
	sms,
	smsWriters,
	plugins,
	pluginHookTimeoutMs,
	env,
	database: sharedDatabase,
}: {
	binding?: "adapter" | "pool";
	providers?: SenlyOptions["providers"];
	baseURL?: string;
	plugins?: SenlyOptions["plugins"];
	pluginHookTimeoutMs?: number;
	email?: SenlyOptions["email"] | null;
	sms?: SenlyOptions["sms"];
	smsWriters?: SenlyOptions["smsWriters"];
	env?: Record<string, string | undefined>;
	database?: TestDatabase;
} = {}): Promise<TestClockApp> => {
	const savedEnv: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
		savedEnv[key] = process.env[key];
		if (value === undefined) {
			delete process.env[key];
		} else process.env[key] = value;
	}
	for (const [key, value] of Object.entries(env ?? {})) {
		if (!(key in savedEnv)) savedEnv[key] = process.env[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	const realPostWebhook = webhookRequest.postWebhook;
	const webhookHits: WebhookHit[] = [];
	const webhookSpy = vi
		.spyOn(webhookRequest, "postWebhook")
		.mockImplementation(async (url, init) => {
			if (!url.startsWith(WEBHOOK_URL)) return realPostWebhook(url, init);
			// SAFETY: the webhook worker always sends a JSON event body.
			const body = JSON.parse(init.body) as JsonObject;
			webhookHits.push({ type: String(body.type), body });
			return new Response("ok", { status: 200 });
		});
	const realFetch = globalThis.fetch;
	const fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(answerSafaricom(realFetch));
	const database: TestDatabase = sharedDatabase ?? (await createTestDatabase());
	const redis: TestRedis = await createTestRedis();
	const client = new Redis({
		host: redis.host,
		port: redis.port,
		lazyConnect: true,
		maxRetriesPerRequest: null,
	});
	await client.connect();
	resetRedis();
	const senly: Payment<SenlyOptions> = createSenly<SenlyOptions>({
		appName: "test-clock-features",
		baseURL,
		providers: providers ?? {
			mobile: testDarajaProvider(darajaFixtureEnv()),
		},
		version: DEFAULT_VERSION,
		database: binding === "pool" ? database.pool : () => database.adapter,
		redis: ioRedisAdapter({ client }),
		testClocks: true,
		email: email ?? undefined,
		sms,
		smsWriters,
		plugins,
		pluginHookTimeoutMs,
	});
	const context: PaymentContext = await senly.$context;

	// STRUCTURAL: body is serialized with JSON.stringify for any route payload.
	const request = async <T = JsonObject>(
		method: string,
		path: string,
		body?: unknown,
		idempotencyKey?: string | null,
	): Promise<ApiResult<T>> => {
		const response = await senly.handler(
			new Request(`${baseURL}/api/billing${path}`, {
				method,
				headers: {
					"content-type": "application/json",
					...(idempotencyKey !== null && {
						"idempotency-key": idempotencyKey ?? crypto.randomUUID(),
					}),
					authorization: `Bearer ${tunnelEventsToken(SECRET)}`,
				},
				...(body !== undefined && { body: JSON.stringify(body) }),
			}),
		);
		const contentType = response.headers.get("content-type");
		const text = contentType?.includes("json") ? await response.text() : "";
		// SAFETY: callers name the response shape of the route they call.
		const json = (text ? JSON.parse(text) : null) as T;
		return { status: response.status, json, contentType };
	};

	const clock = async (
		name = "feature test",
		at = new Date("2030-01-01T00:00:00Z"),
	): Promise<TestClockResponse> => {
		const created = await request<TestClockResponse>("POST", "/test_clocks", {
			name,
			frozen_time: toUnix(at),
		});
		expect(created.status, JSON.stringify(created.json)).toBe(201);
		return created.json;
	};

	let customerSeq = 0;
	const customer = async (
		clockId: string,
		phone: string,
	): Promise<CustomerResponse> => {
		customerSeq += 1;
		const created = await request<CustomerResponse>("POST", "/customers", {
			email: `clock-${customerSeq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
			first_name: "Wanjiku",
			phone_number: phone.startsWith("+") ? phone : `+${phone}`,
			test_clock_id: clockId,
		});
		expect(created.status, JSON.stringify(created.json)).toBe(201);
		return created.json;
	};

	const advance = async (
		clockId: string,
		to: Date,
	): Promise<TestClockResponse> => {
		const ready = await senly.testClocks.advanceAndWait(clockId, {
			to: toUnix(to),
			timeoutMs: 60_000,
		});
		return ready;
	};

	const waitFor = <T>(
		read: () => Promise<T>,
		done: (value: T) => boolean,
		timeout = 30_000,
	) =>
		vi.waitFor(
			async () => {
				const value = await read();
				if (!done(value)) {
					throw new Error(
						`Still waiting; last value: ${JSON.stringify(value)}`,
					);
				}
				return value;
			},
			{ timeout, interval: 100 },
		);

	const events = async (type?: string): Promise<EventRow[]> => {
		const { rows } = await database.pool.query<EventRow>(
			`select id, type, data, object_type, object_id, created_at
			   from events
			  where $1::text is null or type = $1
			  order by created_at, id`,
			[type ?? null],
		);
		return rows;
	};

	const ledgerViolations = () => checkLedgerConservation(database.adapter);
	const ledgerBalanced = async () => (await ledgerViolations()).length === 0;

	const safaricomCalls = () =>
		fetchSpy.mock.calls.filter(([input]) => callsSafaricomApi(input));

	const teardown = async () => {
		await senly.close();
		webhookSpy.mockRestore();
		fetchSpy.mockRestore();
		resetRedis();
		client.disconnect();
		await redis.teardown();
		if (!sharedDatabase) await database.teardown();
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};

	return {
		senly,
		context,
		database,
		request,
		clock,
		customer,
		advance,
		waitFor,
		events,
		ledgerBalanced,
		ledgerViolations,
		safaricomCalls,
		webhooks: () => [...webhookHits],
		teardown,
	};
};

export const payOpenSubscriptionInvoice = async (
	app: TestClockApp,
	subscriptionId: string,
	methodId: string,
) => {
	const store = app.context.internalAdapter;
	const invoices = await app.waitFor(
		() => store.findPendingSubscriptionInvoices(stripPrefix(subscriptionId)),
		(rows) => rows.some((row) => row.status === "OPEN"),
	);
	expect(invoices.map((row) => row.status)).toEqual(["OPEN"]);
	const invoice = invoices[0]!;
	const result = await app.request("POST", `/invoices/${invoice.id}/pay`, {
		payment_method_id: methodId,
	});
	expect(result.status, JSON.stringify(result.json)).toBe(200);
	await app.waitFor(
		() => store.findInvoiceById(invoice.id),
		(row) => row?.status === "PAID",
	);
};
