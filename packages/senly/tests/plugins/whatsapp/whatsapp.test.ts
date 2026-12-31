import { buildSchema, generateSQL } from "@senly/schema/engine";
import { UnrecoverableError } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import type {
	SenlyInvoiceHookEvent,
	SenlyPluginContext,
	SenlyRefundHookEvent,
	SenlyUsageAlertNotification,
} from "@/core/plugins/types";
import { RetryUsageAlert } from "@/core/plugins/usage-alert-retry";
import {
	computeMetaHubSignature,
	createWhatsAppCloudClient,
	signPayButtonPayload,
	verifyMetaHubSignature,
	verifyPayButtonPayload,
	WHATSAPP_ERROR_CODES,
	WHATSAPP_JOB_EXECUTE_SIGNED_PAY,
	WHATSAPP_JOB_PROCESS_CATALOG_ORDER,
	WHATSAPP_JOB_SEND_OUTBOUND,
	type WhatsAppCloudClient,
	WhatsAppProviderApiError,
	whatsapp,
	whatsappErrors,
	whatsappEvents,
	whatsappTables,
} from "@/core/plugins/whatsapp";
import {
	loadWhatsAppEnvCredentials,
	resolveWhatsAppOptions,
} from "@/core/plugins/whatsapp/types";
import type { PaymentContext } from "@/core/types/context";
import type {
	DBAdapter,
	DBTransactionAdapter,
	Where,
} from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

type RowCell =
	| string
	| number
	| boolean
	| Date
	| null
	| undefined
	| Record<string, string | number | boolean | null | undefined>;
type Row = Record<string, RowCell>;

const createInMemoryAdapter = (
	initialTables: Record<string, Row[]> = {},
): DBAdapter => {
	const tables = new Map<string, Row[]>();
	for (const [name, rows] of Object.entries(initialTables)) {
		tables.set(
			name,
			rows.map((r) => ({ ...r })),
		);
	}
	const getTable = (model: string): Row[] => {
		let rows = tables.get(model);
		if (!rows) {
			rows = [];
			tables.set(model, rows);
		}
		return rows;
	};
	const matchesWhere = (row: Row, where?: Where[]): boolean => {
		if (!where || where.length === 0) return true;
		return where.every((cond) => row[cond.field] === cond.value);
	};

	const impl = {
		id: "in-memory-whatsapp-test",
		async create({ model, data }: { model: string; data: Row }) {
			const rows = getTable(model);
			const copy = { ...data };
			rows.push(copy);
			return copy;
		},
		async findOne({ model, where }: { model: string; where: Where[] }) {
			const row = getTable(model).find((r) => matchesWhere(r, where));
			return row ? { ...row } : null;
		},
		async findMany({ model, where }: { model: string; where?: Where[] }) {
			return getTable(model)
				.filter((r) => matchesWhere(r, where))
				.map((r) => ({ ...r }));
		},
		async update({
			model,
			where,
			update,
		}: {
			model: string;
			where: Where[];
			update: Row;
		}) {
			const rows = getTable(model);
			const idx = rows.findIndex((r) => matchesWhere(r, where));
			if (idx === -1) return null;
			rows[idx] = { ...rows[idx], ...update };
			return { ...rows[idx] };
		},
		async updateMany() {
			return 0;
		},
		async delete({ model, where }: { model: string; where: Where[] }) {
			const rows = getTable(model);
			const idx = rows.findIndex((r) => matchesWhere(r, where));
			if (idx !== -1) rows.splice(idx, 1);
		},
		async deleteMany({ model, where }: { model: string; where: Where[] }) {
			const rows = getTable(model);
			let removed = 0;
			for (let i = rows.length - 1; i >= 0; i -= 1) {
				if (matchesWhere(rows[i]!, where)) {
					rows.splice(i, 1);
					removed += 1;
				}
			}
			return removed;
		},
		async count({ model, where }: { model: string; where?: Where[] }) {
			return getTable(model).filter((r) => matchesWhere(r, where)).length;
		},
	};

	// SAFETY: in-memory DBAdapter test double implements the CRUD subset used by whatsapp/store.
	return partialFake<DBAdapter>({
		...(impl as Partial<DBAdapter>),
		transaction: async (callback) =>
			callback(
				// SAFETY: in-memory test double runs transactions inline on the same adapter.
				partialFake<DBTransactionAdapter>(
					impl as Partial<DBTransactionAdapter>,
				),
			),
	});
};

const TEST_SECRET = "wa-test-secret-0123456789abcdef0123456789abcdef";
const TEST_ENV = {
	WHATSAPP_ACCESS_TOKEN: "EAAG_test_access_token",
	WHATSAPP_PHONE_NUMBER_ID: "109876543210",
	WHATSAPP_APP_SECRET: "meta_app_secret_xyz",
	WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify_token_abc",
	WHATSAPP_API_VERSION: "v21.0",
};

interface EmittedEventRecord {
	name: string;
	data: Record<string, string | number | boolean | null | string[]>;
}

interface EnqueuedJobRecord {
	name: string;
	payload: Record<string, RowCell | { priceId: string; quantity: number }[]>;
}

const createMockPluginContext = (
	adapter: DBAdapter,
	overrides: {
		invoices?: Record<
			string,
			{ id: string; customer_id: string; status?: string }
		>;
		prices?: Record<string, { id: string; active: boolean }>;
	} = {},
) => {
	const emittedEvents: EmittedEventRecord[] = [];
	const enqueuedJobs: EnqueuedJobRecord[] = [];

	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "whatsapp",
		namespace: "whatsapp",
		appName: "TestApp",
		baseURL: "http://localhost:3000",
		version: "2026-11-26",
		secret: TEST_SECRET,
		adapter,
		internalAdapter: {
			findInvoiceById: async (id: string) =>
				overrides.invoices?.[id]
					? partialFake<
							NonNullable<
								Awaited<
									ReturnType<
										SenlyPluginContext["internalAdapter"]["findInvoiceById"]
									>
								>
							>
						>(overrides.invoices[id])
					: null,
			findPriceById: async (id: string) =>
				overrides.prices?.[id]
					? partialFake<
							NonNullable<
								Awaited<
									ReturnType<
										SenlyPluginContext["internalAdapter"]["findPriceById"]
									>
								>
							>
						>(overrides.prices[id])
					: null,
		},
		lifecycle: {
			customerResolved: async () => {},
			customerCreated: async () => {},
		},
		logger: {
			set: () => {},
			debug: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		},
		rateLimit: () => createPaymentMiddleware(async () => ({})),
		events: {
			emit: async (name, data) => {
				// SAFETY: plugin events emit flat JSON-compatible event records in tests.
				emittedEvents.push({
					name,
					data: data as EmittedEventRecord["data"],
				});
				return { id: "evt_test" };
			},
		},
		jobs: {
			enqueue: async (name, payload) => {
				// SAFETY: plugin jobs enqueue structured object payloads in tests.
				enqueuedJobs.push({
					name,
					payload: payload as EnqueuedJobRecord["payload"],
				});
				return null;
			},
		},
	});

	return { ctx, emittedEvents, enqueuedJobs };
};

const callContext = partialFake<PaymentContext>({
	options: { version: "2026-11-26" },
});

describe("whatsapp plugin", () => {
	const savedEnv: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const key of Object.keys(TEST_ENV)) {
			savedEnv[key] = process.env[key];
			// SAFETY: key is iterated directly from Object.keys(TEST_ENV).
			process.env[key] = TEST_ENV[key as keyof typeof TEST_ENV];
		}
	});

	afterEach(() => {
		for (const [key, value] of Object.entries(savedEnv)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});

	it("compiles portable PostgreSQL and MySQL DDL for all three WhatsApp tables", () => {
		const plugins = pluginSchemasToSchemaPlugins([
			{ id: "whatsapp", schema: { tables: whatsappTables } },
		]);
		const schema = buildSchema({ tables: {}, plugins });

		for (const dialect of ["postgres", "mysql"] as const) {
			const { sql } = generateSQL({ dialect, schema });
			const joined = sql.join("\n");
			expect(joined).toContain("whatsapp_customer_links");
			expect(joined).toContain("whatsapp_deliveries");
			expect(joined).toContain("whatsapp_inbound_events");
		}
	});

	it("exposes every WHATSAPP_ERROR_CODES entry and declares all 5 webhook events", () => {
		const codes = Object.values(whatsappErrors).map((fn) => fn().code);
		expect(codes.sort()).toEqual([...WHATSAPP_ERROR_CODES].sort());

		const events = Object.values(whatsappEvents).map((e) => ({
			name: e.name,
			webhook: e.webhook,
		}));
		expect(events).toEqual([
			{ name: "whatsapp.message.received", webhook: true },
			{ name: "whatsapp.message.failed", webhook: true },
			{ name: "whatsapp.checkout.prompted", webhook: true },
			{ name: "whatsapp.order.unmapped", webhook: true },
			{ name: "whatsapp.customer.opted_out", webhook: true },
		]);
	});

	it("validates options and fails fast when required env variables are missing", () => {
		const resolved = resolveWhatsAppOptions();
		expect(resolved.autoLinkByPhone).toBe(true);
		expect(resolved.optOutKeywords).toEqual(["STOP", "UNSUBSCRIBE", "CANCEL"]);
		expect(resolved.checkout.enabled).toBe(true);
		expect(resolved.checkout.catalogOrders).toBe(true);

		expect(() =>
			resolveWhatsAppOptions({
				notifications: { invoicePaid: { name: "", language: "en" } },
			}),
		).toThrow();
		expect(whatsapp().usageAlert).toBeUndefined();
		expect(() =>
			whatsapp({
				notifications: {
					usageAlertThresholdReached: { name: "usage", language: " " },
				},
			}),
		).toThrow();

		delete process.env.WHATSAPP_ACCESS_TOKEN;
		expect(() => loadWhatsAppEnvCredentials()).toThrow(/WHATSAPP_ACCESS_TOKEN/);
	});

	it("verifies Meta HMAC-SHA256 signatures and signed Quick Reply pay button payloads", () => {
		const rawBody = JSON.stringify({ entry: [] });
		const sig = computeMetaHubSignature(rawBody, TEST_ENV.WHATSAPP_APP_SECRET);
		expect(
			verifyMetaHubSignature(rawBody, sig, TEST_ENV.WHATSAPP_APP_SECRET),
		).toBe(true);
		expect(
			verifyMetaHubSignature(`${rawBody} `, sig, TEST_ENV.WHATSAPP_APP_SECRET),
		).toBe(false);
		expect(verifyMetaHubSignature(rawBody, "invalid", "secret")).toBe(false);

		const t0 = new Date("2026-12-11T12:00:00Z");
		const payload = signPayButtonPayload("inv_123", TEST_SECRET, t0, 3600);
		expect(
			verifyPayButtonPayload(
				payload,
				TEST_SECRET,
				new Date("2026-12-11T12:30:00Z"),
			),
		).toEqual({ invoiceId: "inv_123" });

		expect(
			verifyPayButtonPayload(
				payload,
				TEST_SECRET,
				new Date("2026-12-11T13:01:00Z"),
			),
		).toBeNull();
		expect(
			verifyPayButtonPayload(
				payload.replace("inv_123", "inv_999"),
				TEST_SECRET,
				t0,
			),
		).toBeNull();
	});

	it("classifies Meta Cloud API success, non-retryable 4xx, and retryable 429/5xx errors", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ messages: [{ id: "wamid.HBgM123" }] }), {
					status: 200,
				}),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						error: { message: "Re-engagement message", code: 131047 },
					}),
					{ status: 400 },
				),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({ error: { message: "Rate limited", code: 4 } }),
					{ status: 429 },
				),
			);

		const client = createWhatsAppCloudClient({ fetchImpl: fetchMock });
		const req = {
			accessToken: TEST_ENV.WHATSAPP_ACCESS_TOKEN,
			phoneNumberId: TEST_ENV.WHATSAPP_PHONE_NUMBER_ID,
			apiVersion: "v21.0",
			payload: {
				messaging_product: "whatsapp" as const,
				recipient_type: "individual" as const,
				to: "254712345678",
				type: "text" as const,
				text: { body: "Hello" },
			},
		};

		expect(await client.sendMessage(req)).toEqual({
			providerMessageId: "wamid.HBgM123",
		});

		await expect(client.sendMessage(req)).rejects.toMatchObject({
			name: "WhatsAppProviderApiError",
			failureCode: "131047",
			retryable: false,
		});

		await expect(client.sendMessage(req)).rejects.toMatchObject({
			name: "WhatsAppProviderApiError",
			status: 429,
			retryable: true,
		});
	});

	const usageFixture = () => {
		const { ctx, emittedEvents } = createMockPluginContext(
			createInMemoryAdapter(),
		);
		const request = vi.fn<typeof fetch>();
		const plugin = whatsapp({
			notifications: {
				usageAlertThresholdReached: { name: "usage", language: "en" },
			},
			client: createWhatsAppCloudClient({ fetchImpl: request }),
		});
		const { links, messages } = plugin.endpoints(ctx);
		const event = partialFake<SenlyUsageAlertNotification>({
			customerId: "cus_alert",
			idempotencyKey: "usage-1",
			finalAttempt: false,
			text: "API\n calls: 8 of 10 units used.",
			signal: new AbortController().signal,
		});
		const send = (finalAttempt = false) =>
			plugin.usageAlert!({ ...event, finalAttempt }, ctx);
		const cancel = () => plugin.usageAlertCancelled(event.idempotencyKey, ctx);
		const link = (phoneNumber: string) =>
			links.link({
				body: { customerId: event.customerId, phoneNumber },
				context: callContext,
			});
		const history = async () =>
			(
				await messages.listDeliveries({
					query: { customerId: event.customerId },
					context: callContext,
				})
			).data;
		return {
			request,
			send,
			cancel,
			link,
			links,
			event,
			history,
			emittedEvents,
			ctx,
		};
	};

	it("retries a WhatsApp usage alert once per rate rejection and reuses its delivery record", async () => {
		const { request, send, link, links, event, history, emittedEvents, ctx } =
			usageFixture();
		const phoneNumber = "+254712345678";
		request
			.mockResolvedValueOnce(
				Response.json(
					{ error: { code: 131056 } },
					{
						status: 400,
						headers: { "Retry-After": "12" },
					},
				),
			)
			.mockResolvedValueOnce(
				Response.json({ messages: [{ id: "wamid.usage" }] }),
			);
		await send();
		await link(phoneNumber);
		await links.optOut({ body: { phoneNumber }, context: callContext });
		await send();
		expect(request).not.toHaveBeenCalled();
		expect(await history()).toEqual([]);
		await links.optIn({ body: { phoneNumber }, context: callContext });
		vi.spyOn(ctx.adapter, "findOne").mockRejectedValueOnce(
			new Error("Read unavailable"),
		);
		await expect(send()).rejects.toBeInstanceOf(RetryUsageAlert);
		expect(request).not.toHaveBeenCalled();
		const rejected = send();
		await expect(rejected).rejects.toBeInstanceOf(RetryUsageAlert);
		await expect(rejected).rejects.toMatchObject({ retryAfterMs: 12_000 });
		const [waiting] = await history();
		expect(waiting).toMatchObject({ status: "queued", failureCode: null });
		expect(emittedEvents.map((event) => event.name)).not.toContain(
			"whatsapp.message.failed",
		);
		await Promise.all([send(), send()]);
		await send();
		expect(request).toHaveBeenCalledTimes(2);
		const retry = request.mock.calls[1]?.[1];
		expect(retry?.signal).toBe(event.signal);
		expect(retry?.redirect).toBe("error");
		expect(JSON.parse(String(retry?.body))).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "254712345678",
			type: "template",
			template: {
				name: "usage",
				language: { code: "en" },
				components: [
					{
						type: "body",
						parameters: [
							{ type: "text", text: "API calls: 8 of 10 units used." },
						],
					},
				],
			},
		});
		expect(await history()).toEqual([
			expect.objectContaining({
				id: waiting!.id,
				status: "sent",
				failureCode: null,
				providerMessageId: "wamid.usage",
			}),
		]);
	});

	it("reports an exhausted usage alert once and never retries a terminal delivery", async () => {
		const { request, send, link, history, emittedEvents } = usageFixture();
		request
			.mockResolvedValueOnce(new Response(null, { status: 429 }))
			.mockResolvedValueOnce(new Response(null, { status: 429 }));
		await link("0712345678");
		await expect(send()).rejects.toBeInstanceOf(RetryUsageAlert);
		await expect(send(true)).rejects.toBeInstanceOf(RetryUsageAlert);
		await send();
		expect(request).toHaveBeenCalledTimes(2);
		expect(await history()).toMatchObject([
			{ status: "failed", failureCode: "WHATSAPP_RATE_LIMITED" },
		]);
		expect(emittedEvents).toMatchObject([
			{
				name: "whatsapp.message.failed",
				data: { failureCode: "WHATSAPP_RATE_LIMITED" },
			},
		]);
	});

	for (const reason of ["opt-out", "cancellation"] as const)
		it(`closes a pending usage alert after ${reason} without sending again`, async () => {
			const { request, send, cancel, link, links, history, emittedEvents } =
				usageFixture();
			const phoneNumber = "0712345678";
			request.mockResolvedValueOnce(new Response(null, { status: 429 }));
			await link(phoneNumber);
			await expect(send()).rejects.toBeInstanceOf(RetryUsageAlert);
			if (reason === "opt-out") {
				await links.optOut({ body: { phoneNumber }, context: callContext });
				await send();
			}
			await cancel();
			await cancel();
			expect(await history()).toMatchObject([
				{
					status: "failed",
					failureCode:
						reason === "opt-out"
							? "WHATSAPP_CUSTOMER_OPTED_OUT"
							: "WHATSAPP_USAGE_ALERT_CANCELLED",
				},
			]);
			expect(
				emittedEvents.filter(
					(event) => event.name === "whatsapp.message.failed",
				),
			).toHaveLength(1);
			expect(request).toHaveBeenCalledTimes(1);
		});

	it("keeps a rejected usage alert from following a customer to another phone", async () => {
		const { request, send, link, links, history } = usageFixture();
		request.mockResolvedValueOnce(new Response(null, { status: 429 }));
		await link("0712345678");
		await expect(send()).rejects.toBeInstanceOf(RetryUsageAlert);
		const phoneNumber = "0712345679";
		await link(phoneNumber);
		await links.optIn({ body: { phoneNumber }, context: callContext });
		await send();
		expect(request).toHaveBeenCalledTimes(1);
		expect(await history()).toEqual([
			expect.objectContaining({
				status: "failed",
				failureCode: "WHATSAPP_LINK_NOT_FOUND",
				toPhone: "254712345678",
			}),
		]);
	});

	it("reports an unconfirmed WhatsApp usage alert without repeating the submission", async () => {
		const { request, send, link, history, emittedEvents } = usageFixture();
		request.mockRejectedValueOnce(new TypeError("connection lost"));
		await link("0712345678");
		await expect(send()).rejects.toBeInstanceOf(WhatsAppProviderApiError);
		await send();
		expect(request).toHaveBeenCalledTimes(1);
		expect(await history()).toEqual([
			expect.objectContaining({
				status: "failed",
				failureCode: "WHATSAPP_SEND_ERROR",
			}),
		]);
		expect(emittedEvents).toEqual([
			expect.objectContaining({ name: "whatsapp.message.failed" }),
		]);
	});

	it("enforces 24h window, opt-out, webhook verification, dedup, signed pay buttons, and catalog orders", async () => {
		const adapter = createInMemoryAdapter({
			prices: [
				{
					id: "01923f3a-7c2e-7000-8000-000000000001",
					active: true,
					metadata: { whatsapp_retailer_id: "SKU-COFFEE-1KG" },
				},
			],
		});
		const { ctx, emittedEvents, enqueuedJobs } = createMockPluginContext(
			adapter,
			{
				invoices: {
					inv_owned: { id: "inv_owned", customer_id: "cus_1" },
					inv_other: { id: "inv_other", customer_id: "cus_other" },
				},
			},
		);

		const sendMessage = vi
			.fn<WhatsAppCloudClient["sendMessage"]>()
			.mockResolvedValue({ providerMessageId: "wamid.out.1" });

		const plugin = whatsapp({
			notifications: {
				invoiceFinalized: { name: "senly_invoice_due", language: "en" },
				invoicePaid: { name: "senly_receipt", language: "en" },
			},
			client: { sendMessage },
		});
		plugin.init?.();
		const endpoints = plugin.endpoints!(ctx);
		const jobs = plugin.jobs!();

		const linked = await endpoints.links.link({
			body: { customerId: "cus_1", phoneNumber: "0712345678" },
			context: callContext,
		});
		expect(linked).toMatchObject({
			customerId: "cus_1",
			phoneNumber: "254712345678",
			waId: "254712345678",
			optedIn: true,
			sessionWindowOpen: false,
		});

		await expect(
			endpoints.messages.sendText({
				body: {
					to: "+254712345678",
					body: "Hello",
					idempotencyKey: "txt-closed-1",
				},
				context: callContext,
			}),
		).rejects.toMatchObject({
			cause: { code: "WHATSAPP_SESSION_WINDOW_CLOSED" },
		});

		const challengeResp = await endpoints.webhookVerify({
			query: {
				"hub.mode": "subscribe",
				"hub.verify_token": TEST_ENV.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
				"hub.challenge": "1158201444",
			},
			context: callContext,
		});
		expect(challengeResp).toBeInstanceOf(Response);
		if (challengeResp instanceof Response) {
			expect(challengeResp.status).toBe(200);
			expect(await challengeResp.text()).toBe("1158201444");
		}

		await expect(
			endpoints.webhookVerify({
				query: {
					"hub.mode": "subscribe",
					"hub.verify_token": "wrong",
					"hub.challenge": "123",
				},
				context: callContext,
			}),
		).rejects.toMatchObject({
			cause: { code: "WHATSAPP_WEBHOOK_UNAUTHORIZED" },
		});

		interface TestMetaWebhookPayload {
			entry: {
				changes: {
					value: {
						statuses?: { id: string; status: string }[];
						messages?: {
							id: string;
							from: string;
							type: string;
							text?: { body: string };
							button?: { text: string; payload: string };
							order?: {
								catalog_id: string;
								product_items: {
									product_retailer_id: string;
									quantity: number;
									item_price?: number;
								}[];
							};
						}[];
					};
				}[];
			}[];
		}

		const makeWebhookReq = (
			payload: TestMetaWebhookPayload,
			badSig = false,
		) => {
			const raw = JSON.stringify(payload);
			const sig = badSig
				? "sha256=deadbeef"
				: computeMetaHubSignature(raw, TEST_ENV.WHATSAPP_APP_SECRET);
			return {
				request: new Request("http://localhost:3000/whatsapp/webhook", {
					method: "POST",
					headers: { "x-hub-signature-256": sig },
					body: raw,
				}),
				context: callContext,
			};
		};

		await expect(
			endpoints.webhookReceive(makeWebhookReq({ entry: [] }, true)),
		).rejects.toMatchObject({
			cause: { code: "WHATSAPP_WEBHOOK_UNAUTHORIZED" },
		});

		const inboundPayload = {
			entry: [
				{
					changes: [
						{
							value: {
								messages: [
									{
										id: "wamid.in.1",
										from: "254712345678",
										type: "text",
										text: { body: "Hi there" },
									},
								],
							},
						},
					],
				},
			],
		};
		await endpoints.webhookReceive(makeWebhookReq(inboundPayload));
		await endpoints.webhookReceive(makeWebhookReq(inboundPayload));

		const receivedEvents = emittedEvents.filter(
			(e) => e.name === "whatsapp.message.received",
		);
		expect(receivedEvents).toHaveLength(1);

		const queuedText = await endpoints.messages.sendText({
			body: {
				to: "+254712345678",
				body: "Order received",
				idempotencyKey: "txt-open-1",
			},
			context: callContext,
		});
		expect(queuedText.status).toBe("queued");

		await jobs[WHATSAPP_JOB_SEND_OUTBOUND].handler(
			{ deliveryId: queuedText.id },
			ctx,
		);
		expect(sendMessage).toHaveBeenCalledTimes(1);

		await endpoints.webhookReceive(
			makeWebhookReq({
				entry: [
					{
						changes: [
							{
								value: {
									statuses: [{ id: "wamid.out.1", status: "read" }],
								},
							},
						],
					},
				],
			}),
		);
		await endpoints.webhookReceive(
			makeWebhookReq({
				entry: [
					{
						changes: [
							{
								value: {
									statuses: [{ id: "wamid.out.1", status: "delivered" }],
								},
							},
						],
					},
				],
			}),
		);
		const deliveries = await endpoints.messages.listDeliveries({
			query: { customerId: "cus_1" },
			context: callContext,
		});
		expect(deliveries.data[0]?.status).toBe("read");

		const ownedBtn = signPayButtonPayload("inv_owned", TEST_SECRET);
		const otherBtn = signPayButtonPayload("inv_other", TEST_SECRET);
		await endpoints.webhookReceive(
			makeWebhookReq({
				entry: [
					{
						changes: [
							{
								value: {
									messages: [
										{
											id: "wamid.btn.owned",
											from: "254712345678",
											type: "button",
											button: { text: "Pay now", payload: ownedBtn },
										},
										{
											id: "wamid.btn.other",
											from: "254712345678",
											type: "button",
											button: { text: "Pay now", payload: otherBtn },
										},
									],
								},
							},
						],
					},
				],
			}),
		);
		const payJobs = enqueuedJobs.filter(
			(j) => j.name === WHATSAPP_JOB_EXECUTE_SIGNED_PAY,
		);
		expect(payJobs).toHaveLength(1);
		expect(payJobs[0]?.payload).toMatchObject({
			invoiceId: "inv_owned",
			customerId: "cus_1",
		});

		await endpoints.webhookReceive(
			makeWebhookReq({
				entry: [
					{
						changes: [
							{
								value: {
									messages: [
										{
											id: "wamid.order.ok",
											from: "254712345678",
											type: "order",
											order: {
												catalog_id: "cat_1",
												product_items: [
													{
														product_retailer_id: "SKU-COFFEE-1KG",
														quantity: 2,
														item_price: 1,
													},
												],
											},
										},
										{
											id: "wamid.order.bad",
											from: "254712345678",
											type: "order",
											order: {
												catalog_id: "cat_1",
												product_items: [
													{
														product_retailer_id: "SKU-UNKNOWN",
														quantity: 1,
													},
												],
											},
										},
									],
								},
							},
						],
					},
				],
			}),
		);
		const orderJobs = enqueuedJobs.filter(
			(j) => j.name === WHATSAPP_JOB_PROCESS_CATALOG_ORDER,
		);
		expect(orderJobs).toHaveLength(1);
		expect(orderJobs[0]?.payload).toMatchObject({
			catalogId: "cat_1",
			items: [
				{
					priceId: "price_01923f3a-7c2e-7000-8000-000000000001",
					quantity: 2,
				},
			],
		});
		expect(
			emittedEvents.some(
				(e) =>
					e.name === "whatsapp.order.unmapped" &&
					Array.isArray(e.data.unmappedRetailerIds) &&
					e.data.unmappedRetailerIds[0] === "SKU-UNKNOWN",
			),
		).toBe(true);

		await endpoints.webhookReceive(
			makeWebhookReq({
				entry: [
					{
						changes: [
							{
								value: {
									messages: [
										{
											id: "wamid.stop.1",
											from: "254712345678",
											type: "text",
											text: { body: "stop" },
										},
									],
								},
							},
						],
					},
				],
			}),
		);
		await expect(
			endpoints.messages.sendTemplate({
				body: {
					to: "+254712345678",
					template: "senly_receipt",
					language: "en",
					idempotencyKey: "tpl-opted-out",
				},
				context: callContext,
			}),
		).rejects.toMatchObject({
			cause: { code: "WHATSAPP_CUSTOMER_OPTED_OUT" },
		});

		await endpoints.links.optIn({
			body: { phoneNumber: "+254712345678" },
			context: callContext,
		});
		sendMessage.mockRejectedValueOnce(
			new WhatsAppProviderApiError("Template rejected", {
				status: 400,
				failureCode: "132001",
				retryable: false,
			}),
		);
		const failTpl = await endpoints.messages.sendTemplate({
			body: {
				to: "+254712345678",
				template: "bad_tpl",
				language: "en",
				idempotencyKey: "tpl-fail-1",
			},
			context: callContext,
		});
		await expect(
			jobs[WHATSAPP_JOB_SEND_OUTBOUND].handler({ deliveryId: failTpl.id }, ctx),
		).rejects.toBeInstanceOf(UnrecoverableError);
		expect(
			emittedEvents.some(
				(e) =>
					e.name === "whatsapp.message.failed" &&
					e.data.deliveryId === failTpl.id &&
					e.data.failureCode === "132001",
			),
		).toBe(true);

		const jobCountBefore = enqueuedJobs.length;
		await plugin.hooks?.onInvoiceFinalized?.(
			partialFake<SenlyInvoiceHookEvent>({
				invoiceId: "inv_auto_1",
				invoice: {
					id: "inv_auto_1",
					number: "INV-0042",
					amount_due: 250000,
					amount_paid: 0,
					total: 250000,
					currency: "KES",
				},
				customer: {
					id: "cus_auto_1",
					phone_number: "+254799000111",
				},
			}),
			ctx,
		);
		expect(enqueuedJobs.length).toBe(jobCountBefore + 1);
		expect(enqueuedJobs[enqueuedJobs.length - 1]?.name).toBe(
			WHATSAPP_JOB_SEND_OUTBOUND,
		);
	});

	it("billing hooks cannot transfer WhatsApp consent or restore an opt-out", async () => {
		const { ctx, enqueuedJobs } = createMockPluginContext(
			createInMemoryAdapter(),
		);
		const plugin = whatsapp({
			notifications: { invoiceVoided: { name: "voided", language: "en" } },
		});
		const { links } = plugin.endpoints(ctx);
		const phoneNumber = "254712345678";
		const notify = (id: string, invoiceId: string) =>
			plugin.hooks.onInvoiceVoided(
				partialFake<SenlyInvoiceHookEvent>({
					invoiceId,
					invoice: { id: invoiceId },
					customer: { id, phone_number: phoneNumber },
				}),
				ctx,
			);
		await notify("cus_first", "inv_1");
		await notify("cus_other", "inv_2");
		expect(
			await links.retrieve({ query: { phoneNumber }, context: callContext }),
		).toMatchObject({
			customerId: "cus_first",
			optedIn: true,
		});
		await links.optOut({ body: { phoneNumber }, context: callContext });
		await notify("cus_first", "inv_3");
		await notify("cus_other", "inv_4");
		expect(enqueuedJobs).toHaveLength(1);
		expect(
			await links.retrieve({ query: { phoneNumber }, context: callContext }),
		).toMatchObject({
			customerId: "cus_first",
			optedIn: false,
		});
	});

	it("concurrent WhatsApp relinks cannot replace the winning customer twice", async () => {
		const { link, links } = usageFixture();
		const phoneNumber = "254712345678";
		await link(phoneNumber);
		const results = await Promise.allSettled(
			["cus_left", "cus_right"].map((customerId) =>
				links.link({ body: { customerId, phoneNumber }, context: callContext }),
			),
		);
		const winners = results.filter((result) => result.status === "fulfilled");
		expect(winners).toHaveLength(1);
		expect(
			await links.retrieve({ query: { phoneNumber }, context: callContext }),
		).toEqual(winners[0]!.value);
	});

	it("supports sendButtons, link retrieval/unlink, checkout toggle, custom catalog resolver, and all lifecycle hooks", async () => {
		const adapter = createInMemoryAdapter();
		const { ctx, enqueuedJobs } = createMockPluginContext(adapter, {
			prices: {
				price_custom_1: { id: "price_custom_1", active: true },
			},
		});
		const sendMessage = vi
			.fn<WhatsAppCloudClient["sendMessage"]>()
			.mockResolvedValue({ providerMessageId: "wamid.out.extra" });

		const plugin = whatsapp({
			checkout: {
				enabled: true,
				catalogOrders: true,
				resolveCatalogPrice: ({ retailerId }) =>
					retailerId === "CUSTOM-SKU" ? "price_custom_1" : null,
			},
			notifications: {
				invoicePaid: { name: "tpl_paid", language: "en" },
				invoiceVoided: { name: "tpl_void", language: "en" },
				refundSucceeded: { name: "tpl_refund", language: "en" },
			},
			client: { sendMessage },
		});
		plugin.init?.();
		const endpoints = plugin.endpoints!(ctx);

		await endpoints.links.link({
			body: { customerId: "cus_extra", phoneNumber: "+254722111222" },
			context: callContext,
		});

		const retrieved = await endpoints.links.retrieve({
			query: { customerId: "cus_extra" },
			context: callContext,
		});
		expect(retrieved.phoneNumber).toBe("254722111222");

		const rawInbound = JSON.stringify({
			entry: [
				{
					changes: [
						{
							value: {
								messages: [
									{
										id: "wamid.order.custom",
										from: "254722111222",
										type: "order",
										order: {
											catalog_id: "cat_custom",
											product_items: [
												{ product_retailer_id: "CUSTOM-SKU", quantity: 3 },
											],
										},
									},
								],
							},
						},
					],
				},
			],
		});
		await endpoints.webhookReceive({
			request: new Request("http://localhost:3000/whatsapp/webhook", {
				method: "POST",
				headers: {
					"x-hub-signature-256": computeMetaHubSignature(
						rawInbound,
						TEST_ENV.WHATSAPP_APP_SECRET,
					),
				},
				body: rawInbound,
			}),
			context: callContext,
		});

		const catalogJob = enqueuedJobs.find(
			(j) => j.name === WHATSAPP_JOB_PROCESS_CATALOG_ORDER,
		);
		expect(catalogJob?.payload).toMatchObject({
			items: [{ priceId: "price_custom_1", quantity: 3 }],
		});

		const btnDelivery = await endpoints.messages.sendButtons({
			body: {
				to: "254722111222",
				body: "Choose a plan",
				buttons: [{ id: "starter", title: "Starter" }],
				idempotencyKey: "btn-extra-1",
			},
			context: callContext,
		});
		expect(btnDelivery.messageKind).toBe("interactive");

		const beforeHooks = enqueuedJobs.length;
		await plugin.hooks?.onInvoicePaid?.(
			partialFake<SenlyInvoiceHookEvent>({
				invoiceId: "inv_p1",
				invoice: {
					id: "inv_p1",
					number: "INV-P1",
					amount_paid: 50000,
					total: 50000,
					currency: "KES",
				},
				customer: { id: "cus_extra", phone_number: "254722111222" },
			}),
			ctx,
		);
		await plugin.hooks?.onInvoiceVoided?.(
			partialFake<SenlyInvoiceHookEvent>({
				invoiceId: "inv_v1",
				invoice: { id: "inv_v1", number: "INV-V1" },
				customer: { id: "cus_extra", phone_number: "254722111222" },
			}),
			ctx,
		);
		await plugin.hooks?.onRefundSucceeded?.(
			partialFake<SenlyRefundHookEvent>({
				refundId: "re_1",
				refund: { id: "re_1", amount: 15000, currency: "KES" },
				customer: { id: "cus_extra", phone_number: "254722111222" },
			}),
			ctx,
		);
		expect(enqueuedJobs.length).toBe(beforeHooks + 3);

		const unlinked = await endpoints.links.unlink({
			body: { customerId: "cus_extra" },
			context: callContext,
		});
		expect(unlinked.unlinked).toBe(true);

		const disabledPlugin = whatsapp({
			checkout: { enabled: false },
			client: { sendMessage },
		});
		disabledPlugin.init?.();
		const disabledEndpoints = disabledPlugin.endpoints!(ctx);
		await expect(
			disabledEndpoints.checkout.promptPayment({
				body: {
					phoneNumber: "254722111222",
					items: [{ priceId: "price_1" }],
					idempotencyKey: "chk-disabled",
				},
				context: callContext,
			}),
		).rejects.toMatchObject({ cause: { code: "WHATSAPP_CHECKOUT_DISABLED" } });
	});

	it("classifies network errors and Meta 400 rate-limit codes as retryable", async () => {
		const fetchMock = vi
			.fn<typeof fetch>()
			.mockRejectedValueOnce(new TypeError("fetch failed: ECONNRESET"))
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						error: { message: "Pair rate limit hit", code: 131056 },
					}),
					{ status: 400 },
				),
			);
		const client = createWhatsAppCloudClient({ fetchImpl: fetchMock });
		const req = {
			accessToken: "tok",
			phoneNumberId: "123",
			apiVersion: "v21.0",
			payload: {
				messaging_product: "whatsapp" as const,
				recipient_type: "individual" as const,
				to: "254712345678",
				type: "text" as const,
				text: { body: "Hi" },
			},
		};

		await expect(client.sendMessage(req)).rejects.toMatchObject({
			name: "WhatsAppProviderApiError",
			failureCode: "NETWORK_ERROR",
			retryable: true,
		});
		await expect(client.sendMessage(req)).rejects.toMatchObject({
			name: "WhatsAppProviderApiError",
			failureCode: "131056",
			retryable: true,
		});
	});
});
