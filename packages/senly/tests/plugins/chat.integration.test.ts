import { buildSchema, generateSQL } from "@senly/schema/engine";
import { BenefitGrantStatus } from "@senly/shared";
import { beforeAll, afterAll, test, expect, describe } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { ResolvedSenlyPlugin } from "@/core/plugins/link";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import { telegram } from "@/core/plugins/telegram";
import type {
	TelegramBotClient,
	TelegramClient,
} from "@/core/plugins/telegram";
import * as ts from "@/core/plugins/telegram/store";
import {
	whatsapp,
	computeMetaHubSignature,
	WhatsAppProviderApiError,
} from "@/core/plugins/whatsapp";
import type {
	WhatsAppClient,
	WhatsAppCloudClient,
	WhatsAppSendPayload,
} from "@/core/plugins/whatsapp";
import * as ws from "@/core/plugins/whatsapp/store";
import { attemptSendJobId } from "@/core/queue/queues/jobs";
import type { DBAdapter } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	type TestClockApp,
	type JsonObject,
	testClockUnavailable,
	createTestClockApp,
} from "@/test-support/test-clock-harness";

import { createMeteringKit } from "../metering/kit";

describe.skipIf(testClockUnavailable() !== null)(
	"Chat plugins with PostgreSQL and Redis",
	() => {
		let db: TestDatabase,
			app: TestClockApp,
			wa: ResolvedSenlyPlugin,
			tg: ResolvedSenlyPlugin,
			adapter: DBAdapter,
			priceId: string;
		let sdk: { telegram: TelegramClient; whatsapp: WhatsAppClient };
		const sent: WhatsAppSendPayload[] = [],
			usageMessages: string[] = [],
			dms: string[] = [],
			revoked: string[] = [],
			resume = Promise.withResolvers<void>();
		let started = false;
		let usageAttempts = 0;
		const waClient: WhatsAppCloudClient = {
			async sendMessage({ payload }) {
				if (
					payload.template?.name === "usage_threshold" &&
					++usageAttempts === 1
				)
					throw new WhatsAppProviderApiError("Rate limited", {
						status: 400,
						failureCode: "130429",
						retryable: true,
						retryAfterMs: 10,
					});
				if (payload.template?.name === "outage")
					throw new WhatsAppProviderApiError("simulated 503", {
						retryable: true,
						status: 503,
						failureCode: "503",
					});
				sent.push(payload);
				return { providerMessageId: "out" + sent.length };
			},
		};
		const tgClient = partialFake<TelegramBotClient>({
			async revokeChatInviteLink({ inviteUrl }) {
				revoked.push(inviteUrl);
			},
			async createChatInviteLink({ chatId }) {
				if (chatId === "123") {
					started = true;
					await resume.promise;
				}
				return { inviteUrl: "https://example.test/invite" };
			},
			async sendMessage({ chatId, text }) {
				if (chatId === "7621") usageMessages.push(text);
				if (text.includes("Join here")) dms.push(chatId);
				return { messageId: 1 };
			},
			async banChatMember({ chatId }) {
				if (chatId === "456") throw Error("simulated ban failure");
			},
			async unbanChatMember() {},
		});
		const env = {
			WHATSAPP_ACCESS_TOKEN: "fake",
			WHATSAPP_PHONE_NUMBER_ID: "1",
			WHATSAPP_APP_SECRET: "fake",
			WHATSAPP_WEBHOOK_VERIFY_TOKEN: "fake",
			TELEGRAM_BOT_TOKEN: "fake",
			TELEGRAM_WEBHOOK_SECRET: "fake",
			TELEGRAM_BOT_USERNAME: "testbot",
		};
		const created = async (
			path: string,
			body: Record<
				string,
				string | number | boolean | { price_id: string; quantity: number }[]
			>,
		) => {
			const r = await app.request<{ id: string }>("POST", path, body);
			expect([200, 201], JSON.stringify(r.json)).toContain(r.status);
			return r.json;
		};
		beforeAll(async () => {
			db = await createTestDatabase();
			const plugins = [
				whatsapp({
					client: waClient,
					notifications: {
						usageAlertThresholdReached: {
							name: "usage_threshold",
							language: "en",
						},
					},
					checkout: { resolveCatalogPrice: async () => priceId },
				}),
				telegram({ client: tgClient }),
			];
			const { sql } = generateSQL({
				dialect: "postgres",
				schema: buildSchema({
					tables: {},
					plugins: pluginSchemasToSchemaPlugins(plugins),
				}),
			});
			for (const statement of sql) await db.pool.query(statement);
			app = await createTestClockApp({
				plugins,
				database: db,
				binding: "pool",
				env,
			});
			// SAFETY: the application above registers both plugin namespaces.
			sdk = app.senly as typeof app.senly & typeof sdk;
			await app.context.internalQueues!.payment.pause();
			wa = app.context.plugins.find((x) => x.id === "whatsapp")!;
			tg = app.context.plugins.find((x) => x.id === "telegram")!;
			adapter = wa.pluginContext.adapter;
			const product = await created("/products", { name: "Test item" });
			priceId = (
				await created("/prices", {
					product_id: product.id,
					unit_amount: 10000,
					currency: "KES",
					type: "ONE_TIME",
				})
			).id;
		}, 120000);
		afterAll(async () => {
			resume.resolve();
			try {
				await app?.teardown();
			} finally {
				await db?.teardown();
			}
		}, 120000);
		const phone = "254712345678",
			customerId = "cus_01923f3a-7c2e-7000-8000-000000000001";
		const grantInput = {
			customerId,
			benefitId: "benefit",
			telegramUserId: "2",
		};
		const createChannelGrant = async (
			chatId: string,
			telegramUserId: string | null,
		) => {
			const billing = app.context.internalAdapter;
			const customer = await billing.createCustomer({
				first_name: "Amina",
				email: `chat-${chatId}@example.test`,
				phone_number: `+254700000${chatId}`,
			});
			const benefit = await billing.createBenefit({
				type: "CUSTOM",
				name: "Telegram channel",
				slug: `telegram-${chatId}`,
				properties: {},
			});
			const grant = await billing.createBenefitGrant({
				customer_id: customer.id,
				benefit_id: benefit.id,
				properties: {},
			});
			await billing.updateBenefitGrantStatusIfCurrent(
				grant.id,
				[BenefitGrantStatus.PENDING],
				{ status: BenefitGrantStatus.GRANTED, granted_at: new Date() },
			);
			return ts.upsertChannelGrant(
				adapter,
				{
					customerId: customer.id,
					benefitId: benefit.id,
					benefitGrantId: grant.id,
					chatId,
					telegramUserId,
					status: "pending_link",
				},
				new Date(),
			);
		};
		test("fresh WhatsApp worker can pay an existing invoice and process a catalog order", async () => {
			const to = "254712345699";
			const customer = await app.context.internalAdapter.createCustomer({
				first_name: "Worker",
				email: "worker@example.test",
				phone_number: to,
			});
			const invoice = await created("/invoices", {
				customer_id: customer.id,
				currency: "KES",
				lines: [{ price_id: priceId, quantity: 1 }],
				finalize: true,
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
			});
			for (const name of ["executeSignedPayAction", "processCatalogOrder"]) {
				const job = await wa.jobQueue!.add(name, {
					phoneNumber: to,
					customerId: customer.id,
					waId: to,
					providerMessageId: "wamid." + name,
					invoiceId: invoice.id,
					catalogId: "catalog",
					items: [{ priceId, quantity: 1 }],
				});
				await app.waitFor(
					() => job.getState(),
					(state) => state === "completed" || state === "failed",
					5000,
				);
				const result = await wa.jobQueue!.getJob(job.id!);
				expect(result?.failedReason).toBeUndefined();
				expect(await job.getState()).toBe("completed");
			}
			const { rows } = await db.pool.query(
				`select a.provider, a.network, a.payer_type, a.payer_identifier, p.invoice_id
				 from payment_attempts a join payment_intents p on p.id=a.payment_intent_id
				 where p.customer_id=$1`,
				[stripPrefix(customer.id)],
			);
			expect(rows).toHaveLength(2);
			const invoices = new Set(rows.map((row) => row.invoice_id));
			expect(invoices.size).toBe(2);
			expect(invoices.has(stripPrefix(invoice.id))).toBe(true);
			for (const row of rows)
				expect(row).toMatchObject({
					provider: "mobile",
					network: "mpesa",
					payer_type: "phone",
					payer_identifier: "+" + to,
				});
		});
		test("delivery cursor reaches rows past 100", async () => {
			await db.pool
				.query(`insert into whatsapp_deliveries(id,customer_id,to_phone,message_kind,payload_json,idempotency_key,created_at)
select 'wad_'||n,'pagination','254712345678','text','{}','page'||n,now()::timestamp(3) from generate_series(1,101) n`);
			const page = await sdk.whatsapp.messages.listDeliveries({
				customerId: "pagination",
				limit: 100,
			});
			expect(page.data).toHaveLength(100);
			expect(page.nextCursor).toBeTruthy();
			const last = await sdk.whatsapp.messages.listDeliveries({
				customerId: "pagination",
				limit: 100,
				cursor: page.nextCursor!,
			});
			expect(last.data).toHaveLength(1);
			expect(
				new Set([...page.data, ...last.data].map((item) => item.id)).size,
			).toBe(101);
			expect(last.nextCursor).toBeNull();
		});
		test("persists plugin IDs and deduplicates numeric Telegram updates", async () => {
			const link = await sdk.whatsapp.links.link({
				customerId: "stock",
				phoneNumber: "254712345612",
			});
			expect(link.id).toMatch(/^wal_/);
			const channel = await ts.upsertBenefitChannel(
				adapter,
				{ benefitId: "ben", chatId: "1", title: null, removeOnRevoke: null },
				new Date(),
			);
			expect(channel.id).toMatch(/^tgc_/);
			expect(await ts.recordInboundUpdateOnce(adapter, 101, new Date())).toBe(
				true,
			);
			expect(await ts.recordInboundUpdateOnce(adapter, 101, new Date())).toBe(
				false,
			);
		});
		const post = async (platform: string, payload: JsonObject) => {
			const body = JSON.stringify(payload);
			const auth: Record<string, string> =
				platform === "telegram"
					? { "x-telegram-bot-api-secret-token": "fake" }
					: { "x-hub-signature-256": computeMetaHubSignature(body, "fake") };
			return app.senly.handler(
				new Request(
					"http://localhost:3000/api/billing/" + platform + "/webhook",
					{
						method: "POST",
						body,
						headers: { "content-type": "application/json", ...auth },
					},
				),
			);
		};
		const postWhatsAppText = (
			from: string,
			id: string,
			body: string,
			timestamp?: string | null,
		) => {
			const message: JsonObject = { from, id, type: "text", text: { body } };
			if (timestamp !== undefined) message.timestamp = timestamp;
			return post("whatsapp", {
				entry: [{ changes: [{ value: { messages: [message] } }] }],
			});
		};
		test("Telegram retries failed events and deduplicates completed updates", async () => {
			const events = tg.pluginContext.events,
				emit = events.emit;
			const invoke = (id: number) =>
				post("telegram", { update_id: id, message: { text: "hello" } });
			let calls = 0;
			events.emit = async () => {
				calls++;
				throw Error("event outage");
			};
			try {
				expect((await invoke(201)).status).toBe(500);
				expect(calls).toBe(1);
			} finally {
				events.emit = emit;
			}
			expect((await invoke(201)).status).toBe(200);
			expect((await invoke(201)).status).toBe(200);
			const received = await app.events("telegram.update.received");
			expect(received.map((e) => e.object_id)).toEqual(["201"]);
		});
		for (const platform of ["telegram", "whatsapp"] as const)
			test(
				platform + " uses the explicit payer even for 255-character keys",
				async () => {
					const payment = app.context.internalQueues!.payment;
					const requested =
							platform === "telegram" ? "254712345690" : "254712345692",
						fallback = "254712345691";
					const core = app.context.internalAdapter;
					const customer = await core.createCustomer({
						first_name: "Test",
						email: platform + "@example.test",
						phone_number: requested,
					});
					const method = await core.createPaymentMethod({
						customer_id: customer.id,
						payer: { type: "phone", value: fallback },
						provider: "mobile",
					});
					expect(
						(await core.findCustomerById(customer.id))?.default_payment_method,
					).toBe(method.id);
					if (platform === "telegram")
						await ts.upsertTelegramCustomerLink(
							adapter,
							{
								customerId: customer.id,
								telegramUserId: "998",
								phoneNumber: fallback,
							},
							new Date(),
						);
					else
						await sdk.whatsapp.links.link({
							customerId: customer.id,
							phoneNumber: fallback,
						});
					const input = {
						phoneNumber: requested,
						items: [{ priceId }],
						idempotencyKey: platform.padEnd(255, "a"),
					};
					const prompt = () =>
						platform === "telegram"
							? sdk.telegram.checkout.promptPayment({
									...input,
									telegramUserId: "999",
								})
							: sdk.whatsapp.checkout.promptPayment(input);
					const { invoiceId } = await prompt();
					expect((await prompt()).invoiceId).toBe(invoiceId);
					if (platform === "telegram")
						expect(
							await sdk.telegram.links.findByCustomer({
								customerId: customer.id,
							}),
						).toMatchObject({
							telegramUserId: "998",
							phoneNumber: fallback,
						});
					else
						expect(
							await sdk.whatsapp.links.retrieve({ customerId: customer.id }),
						).toMatchObject({
							phoneNumber: fallback,
							optedIn: true,
						});
					expect(
						(await core.findInvoiceById(invoiceId))?.collection_method,
					).toBe("SEND_INVOICE");
					const { rows } = await db.pool.query<{
						id: string;
						payer_identifier: string;
						provider: string;
						network: string;
						payer_type: string;
						status: string;
					}>(
						`select a.id,a.provider,a.network,a.payer_type,a.payer_identifier,a.status from payment_attempts a join payment_intents p on p.id=a.payment_intent_id where p.invoice_id=$1`,
						[stripPrefix(invoiceId)],
					);
					expect(rows).toHaveLength(1);
					const attempt = rows[0]!;
					expect(attempt.status).toBe("STARTED");
					expect(attempt).toMatchObject({
						provider: "mobile",
						network: "mpesa",
						payer_type: "phone",
						payer_identifier: "+" + requested,
					});
					const job = await payment.getJob(
						attemptSendJobId("pat_" + attempt.id),
					);
					expect(job?.name).toBe("payment:attempt_send");
					expect(app.safaricomCalls()).toHaveLength(0);
					const events = await app.events(platform + ".checkout.prompted");
					expect(
						events.filter((e) => e.object_id === stripPrefix(invoiceId)),
					).toHaveLength(1);
				},
			);
		test("changing numbers clears the old window and requires consent", async () => {
			await ws.upsertCustomerLink(adapter, {
				customerId,
				normalizedPhone: phone,
				lastInboundAt: new Date(),
			});
			const link = await sdk.whatsapp.links.link({
				customerId,
				phoneNumber: "254712345679",
			});
			expect(link.sessionWindowOpen).toBe(false);
			expect(link.optedIn).toBe(false);
		});
		test("a different customer must opt in on a reassigned WhatsApp number", async () => {
			const phoneNumber = "254712345948";
			await ws.upsertCustomerLink(adapter, {
				customerId: "cus_former",
				normalizedPhone: phoneNumber,
				lastInboundAt: new Date(),
			});
			const input = { customerId: "cus_current", phoneNumber };
			expect(await sdk.whatsapp.links.link(input)).toMatchObject({
				...input,
				optedIn: false,
				sessionWindowOpen: false,
				lastInboundAt: null,
			});
			expect((await sdk.whatsapp.links.link(input)).optedIn).toBe(false);
			const seconds = Math.floor(Date.now() / 1000);
			const link = () => sdk.whatsapp.links.retrieve({ phoneNumber });
			for (const timestamp of [
				String(seconds - 60),
				undefined,
				null,
				String(seconds + 600),
			]) {
				const response = await postWhatsAppText(
					phoneNumber,
					`stale-${timestamp}`,
					"START",
					timestamp,
				);
				expect(response.status).toBe(200);
				expect(await link()).toMatchObject({
					optedIn: false,
					lastInboundAt: null,
				});
			}
			await postWhatsAppText(
				phoneNumber,
				"current-consent",
				"START",
				String(seconds),
			);
			expect(await link()).toMatchObject({
				optedIn: true,
				sessionWindowOpen: true,
			});
			await postWhatsAppText(
				phoneNumber,
				"delayed-opt-out",
				"STOP",
				String(seconds - 60),
			);
			expect((await link()).optedIn).toBe(false);
			expect((await sdk.whatsapp.links.optIn({ phoneNumber })).optedIn).toBe(
				true,
			);
		});
		test("replacement Telegram user needs to share their own phone", async () => {
			await ts.upsertTelegramCustomerLink(
				adapter,
				{ customerId, telegramUserId: "1", phoneNumber: phone },
				new Date(),
			);
			const { deepLink } = await sdk.telegram.links.createLinkToken({
				customerId,
			});
			const token = new URL(deepLink).searchParams.get("start");
			const linked = await post("telegram", {
				update_id: 203,
				message: { from: { id: 2 }, chat: { id: 2 }, text: "/start " + token },
			});
			expect(linked.status).toBe(200);
			expect(
				(
					await sdk.telegram.links.findByTelegramUser({
						telegramUserId: "2",
					})
				)?.phoneNumber,
			).toBeNull();
		});
		test("a failed Telegram enqueue rolls back token consumption and the retry delivers the grant", async () => {
			const grant = await createChannelGrant("222", null);
			const pendingCustomer = grant.customerId;
			const { deepLink } = await sdk.telegram.links.createLinkToken({
				customerId: pendingCustomer,
			});
			const token = new URL(deepLink).searchParams.get("start");
			const invoke = () =>
				post("telegram", {
					update_id: 204,
					message: {
						from: { id: 22 },
						chat: { id: 22 },
						text: "/start " + token,
					},
				});
			const queue = tg.jobQueue!,
				add = queue.add;
			queue.add = async () => {
				throw Error("queue offline");
			};
			try {
				expect((await invoke()).status).toBe(500);
			} finally {
				queue.add = add;
			}
			expect(
				await sdk.telegram.links.findByCustomer({
					customerId: pendingCustomer,
				}),
			).toBeNull();
			expect((await invoke()).status).toBe(200);
			await app.waitFor(
				() => ts.findChannelGrantById(adapter, grant.id),
				(row) => row?.status === "invited",
				5000,
			);
			await app.waitFor(async () => dms.includes("22"), Boolean, 5000);
			expect((await invoke()).status).toBe(200);
			expect(dms.filter((id) => id === "22")).toHaveLength(1);
		});
		test("failed manual Telegram removal preserves joined state", async () => {
			const g = await ts.upsertChannelGrant(
				adapter,
				{
					...grantInput,
					chatId: "456",
					benefitGrantId: "other",
					status: "joined",
				},
				new Date(),
			);
			await expect(
				sdk.telegram.access.revokeMember({ customerId, chatId: "456" }),
			).rejects.toThrow("simulated ban failure");
			expect((await ts.findChannelGrantById(adapter, g.id))?.status).toBe(
				"joined",
			);
		});
		test("one threshold reaches both customer links and only the throttled channel retries", async () => {
			const externalId = "usage-chat";
			const to = "254712345901";
			const customer = await created("/customers", {
				first_name: "Amina",
				email: "usage-chat@example.test",
				phone_number: "+" + to,
				external_id: externalId,
			});
			await sdk.whatsapp.links.link({
				customerId: customer.id,
				phoneNumber: to,
			});
			await ts.upsertTelegramCustomerLink(
				adapter,
				{
					customerId: customer.id,
					telegramUserId: "7621",
				},
				new Date(),
			);
			const meter = await createMeteringKit(db).seedMeter();
			const alert = await app.request("POST", "/usage_alerts", {
				customer_id: customer.id,
				meter_id: meter.id,
				limit: 10,
				thresholds: [{ type: "PERCENT", value: 80 }],
				channels: ["telegram", "whatsapp"],
			});
			expect(alert.status, JSON.stringify(alert.json)).toBe(201);
			const event = await app.request("POST", "/meter_events", {
				external_customer_id: externalId,
				event_name: meter.event_name,
				properties: { quantity: 8 },
				idempotency_key: "usage-chat-8",
			});
			expect(event.status, JSON.stringify(event.json)).toBe(201);
			const deliveries = await app.waitFor(
				() => sdk.whatsapp.messages.listDeliveries({ customerId: customer.id }),
				({ data }) => data[0]?.status === "sent" && usageMessages.length > 0,
				15_000,
			);
			expect(usageMessages).toEqual([`${meter.name}: 8 of 10 units used.`]);
			expect(usageAttempts).toBe(2);
			expect(deliveries.data).toEqual([
				expect.objectContaining({
					toPhone: to,
					templateName: "usage_threshold",
					failureCode: null,
					providerMessageId: expect.any(String),
				}),
			]);
		}, 30_000);

		test("worker blocks queued messages after opt-out and window expiry", async () => {
			await wa.jobQueue!.pause();
			const ids: string[] = [];
			try {
				for (const [id, to] of [
					["opt", "254712345680"],
					["expired", "254712345681"],
				] as const) {
					const input = { customerId: id, normalizedPhone: to };
					await ws.upsertCustomerLink(adapter, {
						...input,
						lastInboundAt: new Date(),
					});
					const delivery = await sdk.whatsapp.messages.sendText({
						to,
						body: id,
						idempotencyKey: id,
					});
					ids.push(delivery.id);
					if (id === "opt")
						await sdk.whatsapp.links.optOut({ phoneNumber: to });
					else
						await ws.upsertCustomerLink(adapter, {
							...input,
							lastInboundAt: new Date(Date.now() - 90000000),
						});
				}
			} finally {
				await wa.jobQueue!.resume();
			}
			for (const id of ids)
				await app.waitFor(
					() => ws.findDeliveryById(adapter, id),
					(d) => d?.status === "failed",
					5000,
				);
			expect(sent.filter((p) => p.text)).toHaveLength(0);
		});
		test("failed delivery stays terminal", async () => {
			const delivery = await sdk.whatsapp.messages.sendTemplate({
				to: phone,
				template: "hello",
				language: "en",
				idempotencyKey: "sent",
			});
			const row = await app.waitFor(
				() => ws.findDeliveryById(adapter, delivery.id),
				(d) => d?.status === "sent",
				5000,
			);
			const apply = (status: "sent" | "failed") =>
				ws.applyDeliveryStatusWebhook(adapter, {
					providerMessageId: row!.providerMessageId!,
					status,
				});
			await apply("failed");
			await apply("sent");
			expect(await ws.findDeliveryById(adapter, row!.id)).toMatchObject({
				status: "failed",
				failureCode: "PROVIDER_FAILED",
			});
		});
		test("delayed delivered write cannot overwrite read", async () => {
			const delivery = await sdk.whatsapp.messages.sendTemplate({
				to: phone,
				template: "hello",
				language: "en",
				idempotencyKey: "concurrent",
			});
			const row = await app.waitFor(
				() => ws.findDeliveryById(adapter, delivery.id),
				(d) => d?.status === "sent",
				5000,
			);
			const release = Promise.withResolvers<void>();
			let waiting = false;
			// Hold a stale update after its real SELECT until the newer update has committed.
			const delayed: DBAdapter = {
				...adapter,
				update: async (input) => {
					waiting = true;
					await release.promise;
					return adapter.update(input);
				},
			};
			const stale = ws.applyDeliveryStatusWebhook(delayed, {
				providerMessageId: row!.providerMessageId!,
				status: "delivered",
			});
			try {
				await app.waitFor(async () => waiting, Boolean, 5000);
				await ws.applyDeliveryStatusWebhook(adapter, {
					providerMessageId: row!.providerMessageId!,
					status: "read",
				});
				expect((await ws.findDeliveryById(adapter, row!.id))?.status).toBe(
					"read",
				);
			} finally {
				release.resolve();
				await stale;
			}
			expect((await ws.findDeliveryById(adapter, row!.id))?.status).toBe(
				"read",
			);
		});
		test("second worker revokes while first worker creates invite", async () => {
			const g = await createChannelGrant("123", "2");
			const first = await tg.jobQueue!.add("grantChannelAccess", {
				grantId: g.id,
			});
			await app.waitFor(async () => started, Boolean, 5000);
			const second = tg.startJobWorker!();
			try {
				await app.context.internalAdapter.updateBenefitGrantStatusIfCurrent(
					g.benefitGrantId,
					[BenefitGrantStatus.GRANTED],
					{ status: BenefitGrantStatus.REVOKED, revoked_at: new Date() },
				);
				const revoke = await tg.jobQueue!.add("revokeChannelAccess", {
					grantId: g.id,
					removeMember: true,
				});
				await app.waitFor(
					() => revoke.getState(),
					(s) => s === "completed",
					5000,
				);
				expect((await ts.findChannelGrantById(adapter, g.id))?.status).toBe(
					"revoked",
				);
			} finally {
				resume.resolve();
				await second.close();
			}
			await app.waitFor(
				() => first.getState(),
				(s) => s === "completed",
				5000,
			);
			expect((await ts.findChannelGrantById(adapter, g.id))?.status).toBe(
				"revoked",
			);
			expect(dms).not.toContain("2");
			expect(revoked).toContain("https://example.test/invite");
		});
		test("manual invite refuses a revoked grant", async () => {
			await ts.upsertTelegramCustomerLink(
				adapter,
				{ customerId, telegramUserId: "2" },
				new Date(),
			);
			const g = await ts.upsertChannelGrant(
				adapter,
				{
					...grantInput,
					benefitGrantId: "manual",
					chatId: "333",
					status: "revoked",
				},
				new Date(),
			);
			await expect(
				sdk.telegram.access.issueInvite({
					customerId,
					benefitGrantId: "manual",
					chatId: "333",
				}),
			).rejects.toThrow(/eligible Telegram grant/);
			expect((await ts.findChannelGrantById(adapter, g.id))?.status).toBe(
				"revoked",
			);
		});
		test("WhatsApp order retries after queue insertion fails", async () => {
			const queue = wa.jobQueue!,
				add = queue.add;
			const invoke = (id: string) =>
				post("whatsapp", {
					entry: [
						{
							changes: [
								{
									value: {
										messages: [
											{
												id,
												from: phone,
												type: "order",
												order: {
													catalog_id: "catalog",
													product_items: [
														{ product_retailer_id: "sku", quantity: 1 },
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
			let calls = 0;
			await queue.pause();
			try {
				queue.add = async () => {
					calls++;
					throw Error("queue outage");
				};
				try {
					expect((await invoke("first")).status).toBe(500);
					expect(calls).toBe(1);
				} finally {
					queue.add = add;
				}
				expect((await invoke("first")).status).toBe(200);
				expect((await invoke("second")).status).toBe(200);
				const first = await queue.getJob("wa-order-first");
				expect(first?.name).toBe("processCatalogOrder");
				await first?.remove();
				const control = await queue.getJob("wa-order-second");
				expect(control?.name).toBe("processCatalogOrder");
				await control?.remove();
			} finally {
				await queue.resume();
			}
		});
		test("exhausted retries mark delivery failed", async () => {
			const d = await sdk.whatsapp.messages.sendTemplate({
				to: phone,
				template: "outage",
				language: "en",
				idempotencyKey: "retry",
			});
			const id = "wa-send-" + d.id;
			const job = (await wa.jobQueue!.getJob(id))!;
			expect(job.opts.attempts).toBe(5);
			for (let n = 1; n < 5; n++) {
				await app.waitFor(
					() => job.getState(),
					(s) => s === "delayed",
					5000,
				);
				await job.promote();
			}
			await app.waitFor(
				() => job.getState(),
				(s) => s === "failed",
				5000,
			);
			expect((await wa.jobQueue!.getJob(id))?.attemptsMade).toBe(5);
			const failed = await app.waitFor(
				() => ws.findDeliveryById(adapter, d.id),
				(row) => row?.status === "failed",
				5000,
			);
			expect(failed?.failureCode).toBe("503");
			await app.waitFor(
				() => app.events("whatsapp.message.failed"),
				(events) => events.some((event) => event.object_id === d.id),
				5000,
			);
		});
		test("delayed inbound keeps an expired window closed", async () => {
			const to = "254712346688";
			await ws.upsertCustomerLink(adapter, {
				customerId: "late",
				normalizedPhone: to,
			});
			const now = Math.floor(Date.now() / 1000);
			const receive = (id: string, age: number | null) =>
				postWhatsAppText(
					to,
					id,
					"hello",
					age === null ? null : String(now - age),
				);
			expect((await receive("invalid", null)).status).toBe(200);
			expect(
				(await ws.findLinkByPhone(adapter, to, new Date()))?.lastInboundAt,
			).toBeNull();
			expect((await receive("late", 90000)).status).toBe(200);
			expect(
				(await ws.findLinkByPhone(adapter, to, new Date()))?.sessionWindowOpen,
			).toBe(false);
			await Promise.all([
				receive("fresh", 30),
				receive("older", 600),
				receive("future", -600),
			]);
			expect(
				(await ws.findLinkByPhone(adapter, to, new Date()))?.lastInboundAt,
			).toBe(new Date((now - 30) * 1000).toISOString());
		});
		test("replayed grant work sends one invitation", async () => {
			const grant = await createChannelGrant("567", "51");
			for (let i = 0; i < 2; i++) {
				const job = await tg.jobQueue!.add("grantChannelAccess", {
					grantId: grant.id,
				});
				await app.waitFor(
					() => job.getState(),
					(s) => s === "completed" || s === "failed",
					5000,
				);
				expect(await job.getState()).toBe("completed");
			}
			expect(dms.filter((x) => x === "51")).toHaveLength(1);
		});
		test("Telegram retries the send and then retries only the event", async () => {
			const grant = await createChannelGrant("777", "53");
			const q = tg.jobQueue!,
				events = tg.pluginContext.events,
				emit = events.emit,
				send = tgClient.sendMessage;
			let attempts = 0;
			const beforeCleanup = revoked.length;
			tgClient.sendMessage = async (input) => {
				if (input.chatId === "53" && ++attempts === 1)
					throw Error("temporary send failure");
				return send(input);
			};
			try {
				const job = await q.add(
					"grantChannelAccess",
					{ grantId: grant.id },
					{ attempts: 2, backoff: { type: "fixed", delay: 30000 } },
				);
				await app.waitFor(
					() => job.getState(),
					(s) => s === "delayed",
					5000,
				);
				expect((await ts.findChannelGrantById(adapter, grant.id))?.status).toBe(
					"pending_link",
				);
				expect(revoked.length).toBe(beforeCleanup + 1);
				expect(
					(await ts.findChannelGrantById(adapter, grant.id))?.inviteUrl,
				).toBeNull();
				events.emit = async () => {
					throw Error("event outage");
				};
				await job.promote();
				await app.waitFor(
					() => job.getState(),
					(s) => s === "completed",
					5000,
				);
				events.emit = emit;
				const retry = (await q.getJob("event-tg-invited-" + grant.id))!;
				await app.waitFor(
					() => retry.getState(),
					(s) => s === "completed",
					5000,
				);
				const replay = await q.add(retry.name, retry.data);
				await app.waitFor(
					() => replay.getState(),
					(s) => s === "completed" || s === "failed",
					5000,
				);
				expect(await replay.getState()).toBe("completed");
				expect(attempts).toBe(2);
				expect(dms.filter((x) => x === "53")).toHaveLength(1);
				expect(
					(await app.events("telegram.member.invited")).filter(
						(e) => e.object_id === grant.id,
					),
				).toHaveLength(1);
			} finally {
				tgClient.sendMessage = send;
				events.emit = emit;
			}
		});
		test("delivery failure notification recovers after event outage", async () => {
			const to = "254712346689";
			await ws.upsertCustomerLink(adapter, {
				customerId: "outage",
				normalizedPhone: to,
			});
			const q = wa.jobQueue!,
				events = wa.pluginContext.events,
				emit = events.emit;
			await q.pause();
			try {
				const d = await sdk.whatsapp.messages.sendTemplate({
					to,
					template: "hi",
					language: "en",
					idempotencyKey: "event-outage",
				});
				await sdk.whatsapp.links.optOut({ phoneNumber: to });
				const job = (await q.getJob("wa-send-" + d.id))!;
				events.emit = async () => {
					throw Error("event outage");
				};
				await q.resume();
				await app.waitFor(
					() => job.getState(),
					(s) => s === "completed",
					5000,
				);
				const retry = (await q.getJob("event-wa-failed-" + d.id))!;
				events.emit = emit;
				if ((await retry.getState()) === "delayed") await retry.promote();
				await app.waitFor(
					() => retry.getState(),
					(s) => s === "completed",
					5000,
				);
				expect((await ws.findDeliveryById(adapter, d.id))?.status).toBe(
					"failed",
				);
				expect(
					(await app.events("whatsapp.message.failed")).filter(
						(e) => e.object_id === d.id,
					),
				).toHaveLength(1);
			} finally {
				events.emit = emit;
				await q.resume();
			}
		});
	},
);
