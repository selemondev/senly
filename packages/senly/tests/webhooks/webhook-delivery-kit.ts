import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { createServer as createNetServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import {
	CollectionMethod,
	Currency,
	EventsEnum,
	PaymentIntentStatus,
} from "@senly/shared";
import type { ConnectionOptions } from "bullmq";
import { Redis } from "ioredis";
import { vi } from "vitest";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import * as webhookRequest from "@/core/queue/workers/webhook-request";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { isDockerAvailable } from "@/test-support/docker-container";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";

export interface ReceivedRequest {
	path: string;
	headers: Record<string, string>;
	body: string;
	receivedAt: number;
	answeredAt: number | null;
	status: number;
}

export interface ReceiverAnswer {
	status: number;
	delayMs?: number;
}

export interface Receiver {
	port: number;
	requests: ReceivedRequest[];
	answer: (request: { path: string; index: number }) => ReceiverAnswer;
	close: () => Promise<void>;
}

export const startReceiver = async (): Promise<Receiver> => {
	const requests: ReceivedRequest[] = [];
	const receiver: Receiver = {
		port: 0,
		requests,
		answer: () => ({ status: 200 }),
		close: async () => {},
	};
	const server: Server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const index = requests.length;
			const path = request.url ?? "/";
			const { status, delayMs = 0 } = receiver.answer({ path, index });
			const record: ReceivedRequest = {
				path,
				headers: Object.fromEntries(
					Object.entries(request.headers).map(([name, value]) => [
						name,
						Array.isArray(value) ? value.join(", ") : (value ?? ""),
					]),
				),
				body: Buffer.concat(chunks).toString("utf8"),
				receivedAt: Date.now(),
				answeredAt: null,
				status,
			};
			requests.push(record);
			setTimeout(() => {
				response.writeHead(status, { "content-type": "text/plain" });
				response.end(status === 200 ? "ok" : "fail");
				record.answeredAt = Date.now();
			}, delayMs);
		});
	});
	const listening = Promise.withResolvers<void>();
	server.listen(0, "127.0.0.1", () => listening.resolve());
	await listening.promise;
	const address = server.address();
	if (!address || !(address instanceof Object)) {
		throw new Error("The receiver did not get a TCP port");
	}
	receiver.port = address.port;
	receiver.close = () => {
		const closed = Promise.withResolvers<void>();
		server.closeAllConnections();
		server.close(() => closed.resolve());
		return closed.promise;
	};
	return receiver;
};

export const routeWebhooksTo = (receiver: Receiver) => {
	// Trade-off: the SSRF guard refuses loopback hosts, so the send is redirected to the local receiver after the guard; the request is still real HTTP with the production headers and body.
	vi.spyOn(webhookRequest, "validateWebhookDestination").mockResolvedValue(
		undefined,
	);
	vi.spyOn(webhookRequest, "postWebhook").mockImplementation(
		async (url, init) =>
			fetch(`http://127.0.0.1:${receiver.port}${new URL(url).pathname}`, {
				method: "POST",
				headers: init.headers,
				body: init.body,
				signal: AbortSignal.timeout(10_000),
			}),
	);
};

export const waitFor = async <T>(
	read: () => Promise<T> | T,
	done: (value: T) => boolean,
	options: { timeoutMs: number; intervalMs?: number; label: string },
): Promise<T> => {
	const deadline = Date.now() + options.timeoutMs;
	let last: T | undefined;
	for (;;) {
		last = await read();
		if (done(last)) return last;
		if (Date.now() >= deadline) {
			throw new Error(
				`Timed out after ${options.timeoutMs} ms waiting for ${options.label}; last value: ${JSON.stringify(last)}`,
			);
		}
		await delay(options.intervalMs ?? 100);
	}
};

export const workerContext = (database: TestDatabase): PaymentContext =>
	partialFake<PaymentContext>({
		options: { version: DEFAULT_VERSION },
		version: DEFAULT_VERSION,
		adapter: database.adapter,
		internalAdapter: database.internalAdapter,
		runtimeEvents: { emit: <T>(value: T) => value },
		plugins: [],
		pluginEvents: {},
		logger: {
			info: () => {},
			warn: () => {},
			error: () => {},
		},
	});

export const startWorkers = async (options: {
	database: TestDatabase;
	connection: ConnectionOptions;
	prefix: string;
	queues: InternalQueues;
	internalAdapter?: InternalAdapter;
}): Promise<WorkerInstances> => {
	const workers = createWorkers({
		context: workerContext(options.database),
		connection: options.connection,
		prefix: options.prefix,
		adapter: options.database.adapter,
		internalAdapter:
			options.internalAdapter ?? options.database.internalAdapter,
		darajaAdapter: createTestDarajaAdapter({}),
		breakers: createProviderCircuitBreakers(),
		queues: options.queues,
		apiVersion: DEFAULT_VERSION,
		webhookSecret: "test_webhook_secret",
	});
	await workers.webhook.waitUntilReady();
	return workers;
};

export const closeWorkers = (
	workers: WorkerInstances | undefined,
	force = false,
) =>
	Promise.allSettled(
		Object.values(workers ?? {}).map((worker) => worker?.close(force)),
	);

export const closeQueues = (queues: InternalQueues | undefined) =>
	Promise.allSettled(
		Object.values(queues ?? {}).map((queue) => queue?.close()),
	);

export const seedEndpoint = (database: TestDatabase) => {
	const path = randomUUID();
	return database.internalAdapter.createWebhookEndpoint(
		withEndpointSecret(
			webhookEndpointCreateRequestSchema.parse({
				url: `https://hooks.example.com/${path}`,
				enabled_events: [EventsEnum.INVOICE_PAID],
				api_version: DEFAULT_VERSION,
			}),
		),
	);
};

export const emitInvoicePaid = async (
	database: TestDatabase,
	queues?: InternalQueues,
) => {
	const event = await database.internalAdapter.createEvent({
		type: EventsEnum.INVOICE_PAID,
		data: INVOICE_PAID_DATA,
		object_type: "invoice",
		object_id: `in_${randomUUID()}`,
		api_version: DEFAULT_VERSION,
	});
	if (queues) {
		await enqueueWebhookDeliveriesForEvent(event, {
			internalAdapter: database.internalAdapter,
			internalQueues: queues,
		});
	}
	const deliveries =
		await database.internalAdapter.findWebhookDeliveriesByEvent(
			stripPrefix(event.id),
		);
	return { event, deliveries };
};

export const deliveryRow = async (
	database: TestDatabase,
	deliveryId: string,
) => {
	const { rows } = await database.pool.query<{
		status: string;
		attempts: number;
		next_retry_at: Date | null;
		updated_at: Date;
		payload: Record<string, JsonRecordValue>;
	}>(
		"select status, attempts, next_retry_at, updated_at, payload from webhook_deliveries where id = $1",
		[stripPrefix(deliveryId)],
	);
	const row = rows[0];
	if (!row) throw new Error(`Delivery ${deliveryId} not found`);
	return row;
};

const REDIS_IMAGE = "redis:7-alpine";

export interface OwnedRedis {
	connection: ConnectionOptions;
	host: string;
	port: number;
	stop: () => void;
	start: () => Promise<void>;
	teardown: () => void;
}

const freePort = async (): Promise<number> => {
	const server = createNetServer();
	const listening = Promise.withResolvers<void>();
	server.listen(0, "127.0.0.1", () => listening.resolve());
	await listening.promise;
	const address = server.address();
	const closed = Promise.withResolvers<void>();
	server.close(() => closed.resolve());
	await closed.promise;
	if (!address || !(address instanceof Object)) {
		throw new Error("No free TCP port was assigned");
	}
	return address.port;
};

const waitForRedis = async (host: string, port: number): Promise<void> => {
	const deadline = Date.now() + 30_000;
	let lastError: unknown;
	while (Date.now() < deadline) {
		const probe = new Redis({
			host,
			port,
			lazyConnect: true,
			maxRetriesPerRequest: 1,
			retryStrategy: () => null,
		});
		probe.on("error", () => {});
		try {
			await probe.connect();
			if ((await probe.ping()) === "PONG") {
				probe.disconnect();
				return;
			}
		} catch (error) {
			lastError = error;
		}
		probe.disconnect();
		await delay(250);
	}
	throw new Error(
		`Redis did not answer on ${host}:${port}: ${String(lastError)}`,
	);
};

export const startOwnedRedis = async (): Promise<OwnedRedis> => {
	if (!isDockerAvailable()) {
		throw new Error("Docker is not available; cannot start a test Redis.");
	}
	const host = "127.0.0.1";
	const port = await freePort();
	const name = `senly-test-webhook-redis-${process.pid}-${randomBytes(4).toString("hex")}`;
	const docker = (...args: string[]) =>
		execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" });
	docker(
		"run",
		"-d",
		"--name",
		name,
		"-p",
		`${host}:${port}:6379`,
		REDIS_IMAGE,
	);
	try {
		await waitForRedis(host, port);
	} catch (error) {
		docker("rm", "-f", "-v", name);
		throw error;
	}
	return {
		connection: { host, port },
		host,
		port,
		stop: () => {
			docker("stop", "--time", "5", name);
		},
		start: async () => {
			docker("start", name);
			await waitForRedis(host, port);
		},
		teardown: () => {
			try {
				docker("rm", "-f", "-v", name);
			} catch {}
		},
	};
};

export interface PayableInvoice {
	invoiceId: string;
	intentId: string;
	job: PaymentCallbackJobData;
}

let sequence = 0;

export const seedPayableInvoice = async (
	database: TestDatabase,
	total = 150_000,
): Promise<PayableInvoice> => {
	sequence += 1;
	const customer = await database.internalAdapter.createCustomer({
		email: `webhook-${randomUUID()}@example.com`,
		first_name: "Wanjiru",
		phone_number: `+2547${String(sequence).padStart(8, "0")}`,
	});
	const invoice = await database.internalAdapter.createInvoice({
		currency: "KES",
		customer_id: customer.id,
		collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
	});
	const invoiceId = stripPrefix(invoice.id);
	await database.pool.query(
		`update invoices
		    set status = 'OPEN', subtotal = $1, total = $1, amount_due = $1,
		        finalized_at = now(), updated_at = now(),
		        number = 'INV-' || upper(right(replace(id::text, '-', ''), 12))
		  where id = $2`,
		[total, invoiceId],
	);
	const intent = await database.internalAdapter.createPaymentIntent({
		amount: total,
		currency: Currency.KES,
		phone_number: customer.phone_number ?? "+254700000000",
		customer_id: customer.id,
		provider: "DARAJA",
		invoice_id: invoiceId,
	});
	const intentId = stripPrefix(intent.id);
	await database.pool.query(
		"update payment_intents set status = $2 where id = $1",
		[intentId, PaymentIntentStatus.PROCESSING],
	);
	await database.pool.query(
		"update invoices set payment_intent_id = $2 where id = $1",
		[invoiceId, intentId],
	);
	return {
		invoiceId,
		intentId,
		job: {
			provider: "DARAJA",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: `EVT_${intentId}`,
			provider_event_payload_hash: `hash_${intentId}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount: total,
		},
	};
};

export const callbackContext = (
	database: TestDatabase,
	queues: InternalQueues,
): PaymentContext => ({
	...workerContext(database),
	appName: "test",
	baseURL: "https://merchant.example.com",
	tunnelURL: "",
	internalQueues: queues,
});

export const settleCallback = (
	database: TestDatabase,
	context: PaymentContext,
	job: PaymentCallbackJobData,
) =>
	handlePaymentCallbackDurable(
		job,
		context,
		database.internalAdapter,
		database.adapter,
		DEFAULT_VERSION,
	);

export const invoiceRow = async (database: TestDatabase, invoiceId: string) => {
	const { rows } = await database.pool.query<{
		status: string;
		amount_paid: string;
		amount_due: string;
	}>("select status, amount_paid, amount_due from invoices where id = $1", [
		invoiceId,
	]);
	const row = rows[0];
	if (!row) throw new Error(`Invoice ${invoiceId} not found`);
	return {
		status: row.status,
		amount_paid: Number(row.amount_paid),
		amount_due: Number(row.amount_due),
	};
};

export const countRows = async (
	database: TestDatabase,
	sql: string,
	params: unknown[] = [],
) => {
	const { rows } = await database.pool.query<{ n: number }>(sql, params);
	return rows[0]?.n ?? 0;
};

export const invoicePaidEventCount = (
	database: TestDatabase,
	invoiceId: string,
) =>
	countRows(
		database,
		"select count(*)::int as n from events where type = 'invoice.paid' and object_id = $1",
		[invoiceId],
	);

export const invoicePaidDeliveryCounts = async (
	database: TestDatabase,
	invoiceId: string,
) => {
	const { rows } = await database.pool.query<{
		endpoint_id: string;
		n: number;
	}>(
		`select d.endpoint_id::text as endpoint_id, count(*)::int as n
		   from webhook_deliveries d
		   join events e on e.id = d.event_id
		  where e.type = 'invoice.paid' and e.object_id = $1
		  group by d.endpoint_id`,
		[invoiceId],
	);
	return Object.fromEntries(rows.map((row) => [row.endpoint_id, row.n]));
};

export const ledgerPostings = async (
	database: TestDatabase,
	intentId: string,
) => {
	const { rows } = await database.pool.query<{
		groups: number;
		legs: number;
		debits: string;
		credits: string;
	}>(
		`select count(distinct entry_group_id)::int as groups,
		        count(*)::int as legs,
		        coalesce(sum(amount) filter (where direction = 'DEBIT'), 0)::text as debits,
		        coalesce(sum(amount) filter (where direction = 'CREDIT'), 0)::text as credits
		   from ledger_entries
		  where source_type = 'payment_intent' and source_id = $1`,
		[intentId],
	);
	const row = rows[0];
	return {
		groups: row?.groups ?? 0,
		legs: row?.legs ?? 0,
		debits: Number(row?.debits ?? 0),
		credits: Number(row?.credits ?? 0),
	};
};
