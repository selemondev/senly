import { createHmac, randomUUID } from "node:crypto";

import { sendyAdapter } from "@senly/email/sendy-adapter";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { realClock } from "@/core/context/clock";
import {
	answerEmailWebhook,
	invoiceEmailReader,
	recordInvoiceEmail,
} from "@/core/emails/delivery";
import { createSenly } from "@/core/init";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { EmailJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { emptyAdapterFactory } from "@/test-support/empty-adapter";
import {
	createTestRedis,
	redisUnavailableReason,
	type TestRedis,
} from "@/test-support/redis-harness";

const webhookSecret = randomUUID();
const invoice: EmailJobData = {
	type: "invoice.finalized",
	to: "customer@example.org",
	customer_id: "cus_1",
	data: {
		invoice_id: "in_553ea7a1-280a-4415-bd15-bf759cafe290",
		invoice_number: "INV-12",
		amount_due: 20000,
		currency: "KES",
	},
};
const callback = (
	eventId: string,
	status: string,
	occurredAt: string,
	signatureKey: string = webhookSecret,
	messageId = "123",
) => {
	const body = JSON.stringify(
		{
			data: {
				type: "webhook-events",
				id: eventId,
				attributes: {
					event: "email." + status,
					occurred_at: occurredAt,
					recipient: { type: "email", address: invoice.to },
				},
				relationships: { message: { data: { type: "emails", id: messageId } } },
			},
		},
		null,
		2,
	);
	const timestamp = String(Math.floor(realClock.now().getTime() / 1000));
	const signature = createHmac("sha256", signatureKey)
		.update(timestamp + "." + body)
		.digest("hex");
	return new Request("https://billing.example.org/custom/email/webhook", {
		method: "POST",
		headers: {
			"Content-Type": "application/vnd.api+json",
			"Sendy-Webhook-Timestamp": timestamp,
			"Sendy-Webhook-Signature": "v1=" + signature,
		},
		body,
	});
};

describe.skipIf(redisUnavailableReason() !== null)(
	"Sendy invoice delivery",
	() => {
		let redis: TestRedis;
		let client: Redis;
		let billing: Payment;
		let ctx: PaymentContext;
		const requests: {
			key: string | null;
			body: BodyInit | null | undefined;
		}[] = [];
		let renders = 0;
		const email = sendyAdapter({
			apiKey: randomUUID(),
			from: "billing@example.org",
			webhookSecret,
			async fetchImpl(url, init) {
				if (init.method === "POST") {
					requests.push({
						key: new Headers(init.headers).get("Idempotency-Key"),
						body: init.body,
					});
					if (requests.length === 1) throw new Error("Response lost");
					return Response.json(
						{
							data: {
								type: "emails",
								id: "123",
								attributes: { status: "queued" },
							},
						},
						{ status: 202 },
					);
				}
				return Response.json({
					data: {
						type: "emails",
						id: url.split("/").at(-1),
						attributes: { status: "accepted" },
					},
				});
			},
		});
		beforeAll(async () => {
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_STUDIO", undefined);
			vi.stubEnv("SENLY_SECRET", randomUUID() + randomUUID());
			redis = await createTestRedis();
			client = new Redis({ host: redis.host, port: redis.port });
			billing = createSenly<SenlyOptions>({
				version: DEFAULT_VERSION,
				baseURL: "https://billing.example.org/custom",
				redis: ioRedisAdapter({ client }),
				database: emptyAdapterFactory,
				email,
				emailWriters: {
					"invoice.finalized": (_data, { defaults }) => ({
						...defaults,
						subject: "Invoice " + ++renders,
					}),
				},
				telemetry: { enabled: false },
			});
			ctx = await billing.$context;
		}, 60000);
		afterAll(async () => {
			await billing?.close();
			client?.disconnect();
			await redis?.teardown();
			vi.unstubAllEnvs();
		}, 60000);

		test("matches early signed feedback to the queued invoice after a lost response and ignores replays and older events", async () => {
			const post = async (request: Request) =>
				(await billing.handler(request)).status;
			expect(
				await post(
					callback("evt_bad", "bounced", "2026-11-26T08:02:00Z", "other"),
				),
			).toBe(401);
			expect(
				await post(callback("evt_1", "delivered", "2026-11-26T08:01:00Z")),
			).toBe(204);
			const job = await ctx.internalQueues?.email?.add(
				"email:invoice.finalized",
				invoice,
				{ attempts: 2, backoff: 1 },
			);
			await vi.waitFor(
				async () => expect(await job?.getState()).toBe("completed"),
				{ timeout: 10000 },
			);
			expect(requests).toHaveLength(2);
			expect(requests[0]?.key).toBeTruthy();
			expect(requests[1]).toEqual(requests[0]);
			const read = ctx.emailDeliveries;
			if (!read) throw new Error("No invoice email lookup");
			expect(await read("553ea7a1-280a-4415-bd15-bf759cafe290")).toMatchObject([
				{
					id: "123",
					type: "invoice.finalized",
					status: "delivered",
					provider: "sendy",
				},
			]);
			expect(
				await post(callback("evt_1", "delivered", "2026-11-26T08:01:00Z")),
			).toBe(204);
			expect(
				await post(callback("evt_2", "delayed", "2026-11-26T08:00:00Z")),
			).toBe(204);
			expect(await read(invoice.data.invoice_id)).toMatchObject([
				{ status: "delivered" },
			]);
			expect(
				await post(callback("evt_3", "complaint", "2026-11-26T08:03:00Z")),
			).toBe(204);
			expect(await read(invoice.data.invoice_id)).toMatchObject([
				{ status: "complaint" },
			]);
			expect(await read("other")).toEqual([]);
		}, 20000);

		test("asks Sendy to retry when Redis cannot save signed feedback", async () => {
			const response = await answerEmailWebhook(
				{
					email,
					redis: {
						...ctx.options.redis,
						async compareAndSet() {
							throw new Error("Redis unavailable");
						},
					},
				},
				callback(
					"evt_store",
					"bounced",
					"2026-11-26T08:10:00Z",
					webhookSecret,
					"125",
				),
				"/custom",
			);
			expect(response?.status).toBe(503);
		});

		test("keeps signed feedback available when Sendy status lookups fail", async () => {
			const data = {
				...invoice,
				data: { ...invoice.data, invoice_id: "in_outage" },
			};
			await billing.handler(
				callback(
					"evt_outage",
					"bounced",
					"2026-11-26T08:10:00Z",
					webhookSecret,
					"125",
				),
			);
			for (const id of ["125", "124"])
				await recordInvoiceEmail(ctx, data, {
					id,
					provider: "sendy",
					accepted: [invoice.to],
				});
			const read = invoiceEmailReader({
				redis: ctx.options.redis,
				email: {
					...email,
					async getDelivery() {
						throw new Error("Sendy unavailable");
					},
				},
			});
			expect(await read?.("in_outage")).toMatchObject([
				{ id: "124", status: "unavailable" },
				{ id: "125", status: "bounced" },
			]);
		});

		test("a signed bounce outranks a delivery reported in the same second", async () => {
			const time = "2026-11-26T08:15:00Z";
			const id = "126";
			const data = {
				...invoice,
				data: { ...invoice.data, invoice_id: "in_tie" },
			};
			await recordInvoiceEmail(ctx, data, {
				id,
				provider: "sendy",
				accepted: [invoice.to],
			});
			await billing.handler(
				callback("evt_bounce", "bounced", time, webhookSecret, id),
			);
			await billing.handler(
				callback("evt_sent", "delivered", time, webhookSecret, id),
			);
			const read = invoiceEmailReader({
				redis: ctx.options.redis,
				email: {
					...email,
					async getDelivery() {
						return {
							id,
							status: "accepted",
							deliveryStatus: "delivered",
							deliveryAt: Date.parse(time) / 1000,
							detail: null,
						};
					},
				},
			});
			expect(await read?.("in_tie")).toMatchObject([{ id, status: "bounced" }]);
		});

		test("keeps concurrent sends, bounds recent history and isolates a different sender", async () => {
			const data = {
				...invoice,
				data: { ...invoice.data, invoice_id: "in_concurrent" },
			};
			const save = (id: string) =>
				recordInvoiceEmail(ctx, data, {
					provider: "sendy",
					id,
					accepted: [invoice.to],
				});
			await Promise.all(["201", "202", "203", "202"].map(save));
			const read = ctx.emailDeliveries;
			if (!read) throw new Error("No invoice email lookup");
			const rows = await read("in_concurrent");
			expect(rows.map((row) => row.id).sort()).toEqual(["201", "202", "203"]);
			expect(rows.every((row) => row.status === "accepted")).toBe(true);
			for (let id = 204; id <= 211; id++) await save(String(id));
			expect(await read("in_concurrent")).toHaveLength(10);
			const other = invoiceEmailReader({
				redis: ctx.options.redis,
				email: sendyAdapter({
					apiKey: randomUUID(),
					from: "other@example.org",
					fetchImpl: async () => {
						throw new Error("Unexpected lookup");
					},
				}),
			});
			expect(await other?.("in_concurrent")).toEqual([]);
		});
	},
);
