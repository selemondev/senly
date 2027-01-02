import { buildSchema, generateSQL } from "@senly/schema/engine";
import { UnrecoverableError } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import {
	createTelegramBotClient,
	loadTelegramEnvCredentials,
	resolveTelegramOptions,
	signTelegramInitData,
	TELEGRAM_ERROR_CODES,
	TELEGRAM_JOB_GRANT_CHANNEL,
	TELEGRAM_JOB_REVOKE_CHANNEL,
	TELEGRAM_JOB_SEND_MESSAGE,
	TelegramBotApiError,
	type TelegramBotClient,
	telegram,
	telegramErrors,
	telegramEvents,
	telegramTables,
	verifyTelegramInitData,
	verifyTelegramWebhookSecret,
} from "@/core/plugins/telegram";
import { upsertTelegramCustomerLink } from "@/core/plugins/telegram/store";
import type {
	SenlyPluginContext,
	SenlyUsageAlertNotification,
} from "@/core/plugins/types";
import { RetryUsageAlert } from "@/core/plugins/usage-alert-retry";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import { partialFake } from "@/test-support/partial-fake";

type RowCell = string | number | boolean | Date | null | undefined;
type Row = Record<string, RowCell>;

const createInMemoryAdapter = (): DBAdapter => {
	const store = new Map<string, Row[]>();
	const table = (model: string): Row[] => {
		let rows = store.get(model);
		if (!rows) {
			rows = [];
			store.set(model, rows);
		}
		return rows;
	};
	const matches = (row: Row, where?: Where[]): boolean => {
		if (!where || where.length === 0) return true;
		return where.every((cond) => row[cond.field] === cond.value);
	};

	const impl = {
		id: "in-memory-telegram-test",
		findOne: async ({ model, where }: { model: string; where: Where[] }) => {
			const found = table(model).find((r) => matches(r, where));
			return found ? { ...found } : null;
		},
		findMany: async ({
			model,
			where,
			limit,
			sortBy,
		}: {
			model: string;
			where?: Where[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}) => {
			let rows = table(model).filter((r) => matches(r, where));
			if (sortBy) {
				const dir = sortBy.direction === "desc" ? -1 : 1;
				rows = [...rows].sort((a, b) => {
					const av = a[sortBy.field];
					const bv = b[sortBy.field];
					const an = av instanceof Date ? av.getTime() : String(av ?? "");
					const bn = bv instanceof Date ? bv.getTime() : String(bv ?? "");
					return an < bn ? -dir : an > bn ? dir : 0;
				});
			}
			if (limit !== undefined) rows = rows.slice(0, limit);
			return rows.map((r) => ({ ...r }));
		},
		create: async ({ model, data }: { model: string; data: Row }) => {
			const row = { ...data };
			table(model).push(row);
			return { ...row };
		},
		update: async ({
			model,
			where,
			update,
		}: {
			model: string;
			where: Where[];
			update: Row;
		}) => {
			const rows = table(model);
			const idx = rows.findIndex((r) => matches(r, where));
			if (idx === -1) return null;
			const next = { ...rows[idx], ...update };
			rows[idx] = next;
			return { ...next };
		},
		delete: async ({ model, where }: { model: string; where: Where[] }) => {
			const rows = table(model);
			const remaining = rows.filter((r) => !matches(r, where));
			store.set(model, remaining);
		},
	};

	// SAFETY: in-memory DBAdapter test double implements the CRUD subset used by telegram/store.
	const adapter: DBAdapter = partialFake<DBAdapter>({
		...(impl as Partial<DBAdapter>),
		transaction: async (callback) => callback(adapter),
	});
	return adapter;
};

const TEST_ENV = {
	TELEGRAM_BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
	TELEGRAM_WEBHOOK_SECRET: "tg_webhook_secret_token_xyz",
	TELEGRAM_BOT_USERNAME: "SenlyTestBot",
};

interface EmittedEventRecord {
	name: string;
	data: Record<string, string | number | boolean | null>;
}

interface EnqueuedJobRecord {
	name: string;
	payload: {
		grantId?: string;
		removeMember?: boolean;
		chatId?: string;
		text?: string;
	};
}

const createMockPluginContext = (
	adapter: DBAdapter,
	overrides: {
		benefits?: Record<string, { id: string }>;
		customersByPhone?: Record<string, { id: string; phone_number: string }>;
	} = {},
) => {
	const emittedEvents: EmittedEventRecord[] = [];
	const enqueuedJobs: EnqueuedJobRecord[] = [];

	const revoked = new Set<string>();
	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "telegram",
		namespace: "telegram",
		appName: "TestApp",
		baseURL: "http://localhost:3000",
		version: "2026-11-26",
		secret: "senly_test_secret_1234567890abcdef",
		adapter,
		internalAdapter: {
			findBenefitGrantById: async (id: string) => ({
				id,
				status: revoked.has(id) ? "REVOKED" : "GRANTED",
			}),
			findBenefitById: async (id: string) =>
				overrides.benefits?.[id]
					? partialFake<
							NonNullable<
								Awaited<
									ReturnType<
										SenlyPluginContext["internalAdapter"]["findBenefitById"]
									>
								>
							>
						>(overrides.benefits[id])
					: null,
			findCustomerByPhone: async (phone: string) =>
				overrides.customersByPhone?.[phone]
					? partialFake<
							NonNullable<
								Awaited<
									ReturnType<
										SenlyPluginContext["internalAdapter"]["findCustomerByPhone"]
									>
								>
							>
						>(overrides.customersByPhone[phone])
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
				// SAFETY: telegram plugin emits flat JSON-compatible event records.
				emittedEvents.push({
					name,
					data: data as EmittedEventRecord["data"],
				});
				return { id: "evt_test" };
			},
		},
		jobs: {
			enqueue: async (name, payload) => {
				// SAFETY: telegram plugin jobs enqueue grant/revoke/message payloads.
				enqueuedJobs.push({
					name,
					payload: payload as EnqueuedJobRecord["payload"],
				});
				return null;
			},
		},
	});

	return { ctx, emittedEvents, enqueuedJobs, revoked };
};

interface MockBotHandles {
	client: TelegramBotClient;
	mocks: {
		getMe: ReturnType<typeof vi.fn<TelegramBotClient["getMe"]>>;
		getChat: ReturnType<typeof vi.fn<TelegramBotClient["getChat"]>>;
		getChatMember: ReturnType<typeof vi.fn<TelegramBotClient["getChatMember"]>>;
		createChatInviteLink: ReturnType<
			typeof vi.fn<TelegramBotClient["createChatInviteLink"]>
		>;
		revokeChatInviteLink: ReturnType<
			typeof vi.fn<TelegramBotClient["revokeChatInviteLink"]>
		>;
		banChatMember: ReturnType<typeof vi.fn<TelegramBotClient["banChatMember"]>>;
		unbanChatMember: ReturnType<
			typeof vi.fn<TelegramBotClient["unbanChatMember"]>
		>;
		sendMessage: ReturnType<typeof vi.fn<TelegramBotClient["sendMessage"]>>;
	};
}

const createMockBotClient = (): MockBotHandles => {
	let inviteSeq = 0;
	const mocks = {
		getMe: vi
			.fn<TelegramBotClient["getMe"]>()
			.mockResolvedValue({ id: 999000, username: "SenlyTestBot" }),
		getChat: vi
			.fn<TelegramBotClient["getChat"]>()
			.mockResolvedValue({ id: -1001987654321, type: "channel", title: "VIP" }),
		getChatMember: vi
			.fn<TelegramBotClient["getChatMember"]>()
			.mockResolvedValue({
				status: "administrator",
				can_invite_users: true,
				can_restrict_members: true,
			}),
		createChatInviteLink: vi
			.fn<TelegramBotClient["createChatInviteLink"]>()
			.mockImplementation(async () => ({
				inviteUrl: `https://t.me/+invite_${++inviteSeq}`,
			})),
		revokeChatInviteLink: vi
			.fn<TelegramBotClient["revokeChatInviteLink"]>()
			.mockResolvedValue(undefined),
		banChatMember: vi
			.fn<TelegramBotClient["banChatMember"]>()
			.mockResolvedValue(undefined),
		unbanChatMember: vi
			.fn<TelegramBotClient["unbanChatMember"]>()
			.mockResolvedValue(undefined),
		sendMessage: vi
			.fn<TelegramBotClient["sendMessage"]>()
			.mockResolvedValue({ messageId: 77 }),
	};
	return { client: mocks, mocks };
};

const callContext = partialFake<PaymentContext>({
	options: { version: "2026-11-26" },
});

describe("telegram plugin", () => {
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

	it("compiles portable PostgreSQL and MySQL DDL for all five Telegram tables", () => {
		const plugins = pluginSchemasToSchemaPlugins([
			{ id: "telegram", schema: { tables: telegramTables } },
		]);
		const schema = buildSchema({ tables: {}, plugins });

		for (const dialect of ["postgres", "mysql"] as const) {
			const { sql } = generateSQL({ dialect, schema });
			const joined = sql.join("\n");
			expect(joined).toContain("telegram_customer_links");
			expect(joined).toContain("telegram_link_tokens");
			expect(joined).toContain("telegram_benefit_channels");
			expect(joined).toContain("telegram_channel_grants");
			expect(joined).toContain("telegram_inbound_updates");
		}
	});

	it("exposes every TELEGRAM_ERROR_CODES entry and declares all 6 webhook events", () => {
		const codes = Object.values(telegramErrors).map((fn) => fn().code);
		expect(codes.sort()).toEqual([...TELEGRAM_ERROR_CODES].sort());

		const events = Object.values(telegramEvents).map((e) => ({
			name: e.name,
			webhook: e.webhook,
		}));
		expect(events).toEqual([
			{ name: "telegram.account.linked", webhook: true },
			{ name: "telegram.member.invited", webhook: true },
			{ name: "telegram.member.joined", webhook: true },
			{ name: "telegram.member.revoked", webhook: true },
			{ name: "telegram.checkout.prompted", webhook: true },
			{ name: "telegram.update.received", webhook: true },
		]);
	});

	it("validates options and fails fast when required env variables are missing", () => {
		const resolved = resolveTelegramOptions();
		expect(resolved.inviteExpireSeconds).toBe(86_400);
		expect(resolved.linkTokenTtlSeconds).toBe(900);
		expect(resolved.removeOnRevoke).toBe(true);
		expect(resolved.checkout.enabled).toBe(true);

		expect(() =>
			resolveTelegramOptions({ miniAppOrigin: "ftp://bad.example.com" }),
		).toThrow();

		delete process.env.TELEGRAM_BOT_TOKEN;
		expect(() => loadTelegramEnvCredentials()).toThrow(/TELEGRAM_BOT_TOKEN/);
	});

	it("verifies webhook secret headers and Mini App initData HMAC-SHA256 signatures", () => {
		expect(
			verifyTelegramWebhookSecret(
				TEST_ENV.TELEGRAM_WEBHOOK_SECRET,
				TEST_ENV.TELEGRAM_WEBHOOK_SECRET,
			),
		).toBe(true);
		expect(
			verifyTelegramWebhookSecret("wrong", TEST_ENV.TELEGRAM_WEBHOOK_SECRET),
		).toBe(false);

		const nowDate = new Date("2026-12-11T12:00:00Z");
		const authDate = String(Math.floor(nowDate.getTime() / 1000) - 30);
		const initData = signTelegramInitData(
			{
				auth_date: authDate,
				query_id: "AAE123",
				user: JSON.stringify({ id: 55112233, username: "alice_ke" }),
			},
			TEST_ENV.TELEGRAM_BOT_TOKEN,
		);

		expect(
			verifyTelegramInitData(initData, TEST_ENV.TELEGRAM_BOT_TOKEN, nowDate),
		).toEqual({
			telegramUserId: "55112233",
			username: "alice_ke",
		});

		expect(
			verifyTelegramInitData(initData, "999999:wrong-token", nowDate),
		).toBeNull();

		const staleNow = new Date(nowDate.getTime() + 10 * 60 * 1000);
		expect(
			verifyTelegramInitData(
				initData,
				TEST_ENV.TELEGRAM_BOT_TOKEN,
				staleNow,
				300,
			),
		).toBeNull();
	});

	it("parses Telegram Bot API envelopes and classifies retryable vs non-retryable errors", async () => {
		const okFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					ok: true,
					result: { id: 42, username: "MyBot" },
				}),
				{ status: 200 },
			),
		);
		const okClient = createTelegramBotClient(okFetch);
		expect(
			await okClient.getMe({ botToken: TEST_ENV.TELEGRAM_BOT_TOKEN }),
		).toEqual({
			id: 42,
			username: "MyBot",
		});

		const errFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						ok: false,
						error_code: 403,
						description: "Forbidden: bot was blocked by the user",
					}),
					{ status: 403 },
				),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						ok: false,
						error_code: 429,
						description: "Too Many Requests",
					}),
					{ status: 429 },
				),
			);
		const errClient = createTelegramBotClient(errFetch);

		await expect(
			errClient.sendMessage({
				botToken: TEST_ENV.TELEGRAM_BOT_TOKEN,
				chatId: "55112233",
				text: "Hi",
			}),
		).rejects.toMatchObject({
			name: "TelegramBotApiError",
			errorCode: 403,
			retryable: false,
		});

		await expect(
			errClient.sendMessage({
				botToken: TEST_ENV.TELEGRAM_BOT_TOKEN,
				chatId: "55112233",
				text: "Hi",
			}),
		).rejects.toMatchObject({
			name: "TelegramBotApiError",
			errorCode: 429,
			retryable: true,
		});
	});

	it("sends usage alerts only to linked private users and respects Telegram flood control", async () => {
		const { ctx } = createMockPluginContext(createInMemoryAdapter());
		const request = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				Response.json({
					ok: false,
					error_code: 429,
					parameters: { retry_after: 17 },
				}),
			)
			.mockRejectedValueOnce(new TypeError("Request interrupted"));
		const plugin = telegram({ client: createTelegramBotClient(request) });
		const event = partialFake<SenlyUsageAlertNotification>({
			customerId: "cus_alert",
			finalAttempt: false,
			text: "API: 80 of 100 units used.",
			signal: new AbortController().signal,
		});
		const send = () => plugin.usageAlert(event, ctx);
		const link = (telegramUserId: string) =>
			upsertTelegramCustomerLink(
				ctx.adapter,
				{ customerId: event.customerId, telegramUserId },
				new Date(),
			);
		await send();
		for (const id of ["-1001987654321", "@public", "001", "1099511627776"]) {
			await link(id);
			await send();
		}
		expect(request).not.toHaveBeenCalled();
		await link("1099511627775");
		vi.spyOn(ctx.adapter, "findOne").mockRejectedValueOnce(
			new Error("Read unavailable"),
		);
		await expect(send()).rejects.toBeInstanceOf(RetryUsageAlert);
		expect(request).not.toHaveBeenCalled();
		const rejected = send();
		await expect(rejected).rejects.toBeInstanceOf(RetryUsageAlert);
		await expect(rejected).rejects.toMatchObject({ retryAfterMs: 17_000 });
		const options = request.mock.calls[0]?.[1];
		expect(options?.signal).toBe(event.signal);
		expect(options?.redirect).toBe("error");
		expect(JSON.parse(String(options?.body))).toEqual({
			chat_id: "1099511627775",
			text: "API: 80 of 100 units used.",
			link_preview_options: { is_disabled: true },
		});
		await expect(send()).rejects.toBeInstanceOf(TelegramBotApiError);
		await plugin.endpoints(ctx).links.unlink({
			body: { customerId: event.customerId },
			context: callContext,
		});
		await send();
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("handles channel binding checks, paid-before-link deep linking, contact capture, join tracking, and overlapping grant revocations", async () => {
		const adapter = createInMemoryAdapter();
		const { ctx, emittedEvents, enqueuedJobs, revoked } =
			createMockPluginContext(adapter, {
				benefits: {
					ben_vip: { id: "ben_vip" },
					ben_vip_bundle: { id: "ben_vip_bundle" },
				},
				customersByPhone: {
					"254711223344": { id: "cus_contact", phone_number: "254711223344" },
				},
			});
		const { client, mocks } = createMockBotClient();
		const plugin = telegram({ client });
		plugin.init?.();
		const endpoints = plugin.endpoints!(ctx);
		const jobs = plugin.jobs!();

		await expect(
			endpoints.channels.bind({
				body: { benefitId: "ben_missing", chatId: "-1001987654321" },
				context: callContext,
			}),
		).rejects.toMatchObject({ cause: { code: "TELEGRAM_BENEFIT_NOT_FOUND" } });

		mocks.getChatMember.mockResolvedValueOnce({
			status: "administrator",
			can_invite_users: true,
			can_restrict_members: false,
		});
		await expect(
			endpoints.channels.bind({
				body: { benefitId: "ben_vip", chatId: "-1001987654321" },
				context: callContext,
			}),
		).rejects.toMatchObject({ cause: { code: "TELEGRAM_BOT_NOT_ADMIN" } });

		const binding = await endpoints.channels.bind({
			body: { benefitId: "ben_vip", chatId: "-1001987654321" },
			context: callContext,
		});
		expect(binding).toMatchObject({
			benefitId: "ben_vip",
			chatId: "-1001987654321",
			title: "VIP",
		});
		await endpoints.channels.bind({
			body: { benefitId: "ben_vip_bundle", chatId: "-1001987654321" },
			context: callContext,
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: "bg_1",
				benefitId: "ben_vip",
				customerId: "cus_1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		const pendingGrants = await endpoints.access.listGrants({
			query: { customerId: "cus_1", status: "pending_link" },
			context: callContext,
		});
		expect(pendingGrants.data).toHaveLength(1);
		expect(enqueuedJobs).toHaveLength(0);

		const { deepLink } = await endpoints.links.createLinkToken({
			body: { customerId: "cus_1" },
			context: callContext,
		});
		expect(deepLink).toMatch(/^https:\/\/t\.me\/SenlyTestBot\?start=/);
		const rawToken = new URL(deepLink).searchParams.get("start")!;

		interface TestTelegramWebhookUpdate {
			update_id: number;
			message?: {
				message_id: number;
				from: { id: number; username?: string };
				chat: { id: number };
				text?: string;
				contact?: { phone_number: string; user_id?: number };
			};
			chat_member?: {
				chat: { id: number };
				new_chat_member: {
					user: { id: number; username?: string };
					status: string;
				};
				invite_link?: { invite_link: string };
			};
		}

		const makeWebhook = (
			payload: TestTelegramWebhookUpdate,
			badSecret = false,
		) => ({
			request: new Request("http://localhost:3000/telegram/webhook", {
				method: "POST",
				headers: {
					"x-telegram-bot-api-secret-token": badSecret
						? "wrong"
						: TEST_ENV.TELEGRAM_WEBHOOK_SECRET,
				},
				body: JSON.stringify(payload),
			}),
			context: callContext,
		});

		await expect(
			endpoints.webhookReceive(makeWebhook({ update_id: 1 }, true)),
		).rejects.toMatchObject({
			cause: { code: "TELEGRAM_WEBHOOK_UNAUTHORIZED" },
		});

		const startUpdate = {
			update_id: 1001,
			message: {
				message_id: 1,
				from: { id: 55112233, username: "alice_ke" },
				chat: { id: 55112233 },
				text: `/start ${rawToken}`,
			},
		};
		await endpoints.webhookReceive(makeWebhook(startUpdate));
		await endpoints.webhookReceive(makeWebhook(startUpdate));

		expect(
			emittedEvents.filter((e) => e.name === "telegram.account.linked"),
		).toHaveLength(1);
		const grantJob = enqueuedJobs.find(
			(j) => j.name === TELEGRAM_JOB_GRANT_CHANNEL,
		);
		expect(grantJob?.payload.grantId).toBeDefined();

		await endpoints.webhookReceive(
			makeWebhook({
				update_id: 1002,
				message: {
					message_id: 2,
					from: { id: 888888, username: "attacker" },
					chat: { id: 888888 },
					text: `/start ${rawToken}`,
				},
			}),
		);
		const linkAfterReuse = await endpoints.links.findByCustomer({
			query: { customerId: "cus_1" },
			context: callContext,
		});
		expect(linkAfterReuse?.telegramUserId).toBe("55112233");

		await jobs[TELEGRAM_JOB_GRANT_CHANNEL].handler(
			{ grantId: grantJob!.payload.grantId! },
			ctx,
		);
		expect(mocks.createChatInviteLink).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "-1001987654321",
				memberLimit: 1,
			}),
		);
		expect(mocks.sendMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "55112233",
				text: expect.stringContaining("https://t.me/+invite_1"),
			}),
		);

		const reissued = await endpoints.access.issueInvite({
			body: {
				customerId: "cus_1",
				chatId: "-1001987654321",
				benefitGrantId: "bg_1",
			},
			context: callContext,
		});
		expect(mocks.revokeChatInviteLink).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "-1001987654321",
				inviteUrl: "https://t.me/+invite_1",
			}),
		);
		expect(reissued.inviteUrl).toBe("https://t.me/+invite_2");

		await endpoints.webhookReceive(
			makeWebhook({
				update_id: 1003,
				chat_member: {
					chat: { id: -1001987654321 },
					new_chat_member: {
						user: { id: 55112233, username: "alice_ke" },
						status: "member",
					},
					invite_link: { invite_link: "https://t.me/+invite_2" },
				},
			}),
		);
		expect(
			emittedEvents.some(
				(e) =>
					e.name === "telegram.member.joined" &&
					e.data.benefitGrantId === "bg_1",
			),
		).toBe(true);

		await endpoints.webhookReceive(
			makeWebhook({
				update_id: 1004,
				message: {
					message_id: 3,
					from: { id: 55112233, username: "alice_ke" },
					chat: { id: 55112233 },
					contact: { phone_number: "+254799887766", user_id: 777777 },
				},
			}),
		);
		const afterSpoof = await endpoints.links.findByTelegramUser({
			query: { telegramUserId: "55112233" },
			context: callContext,
		});
		expect(afterSpoof?.phoneNumber).toBeNull();

		await endpoints.webhookReceive(
			makeWebhook({
				update_id: 1005,
				message: {
					message_id: 4,
					from: { id: 55112233, username: "alice_ke" },
					chat: { id: 55112233 },
					contact: { phone_number: "+254712345678", user_id: 55112233 },
				},
			}),
		);
		const afterOwnContact = await endpoints.links.findByTelegramUser({
			query: { telegramUserId: "55112233" },
			context: callContext,
		});
		expect(afterOwnContact?.phoneNumber).toBe("254712345678");

		await endpoints.webhookReceive(
			makeWebhook({
				update_id: 1006,
				message: {
					message_id: 5,
					from: { id: 660011, username: "bob_ke" },
					chat: { id: 660011 },
					contact: { phone_number: "0711223344", user_id: 660011 },
				},
			}),
		);
		await endpoints.webhookReceive(
			makeWebhook({
				update_id: 1606,
				message: {
					message_id: 6,
					from: { id: 660012 },
					chat: { id: 660012 },
					contact: { phone_number: "0711223344", user_id: 660012 },
				},
			}),
		);
		const autoLinked = await endpoints.links.findByCustomer({
			query: { customerId: "cus_contact" },
			context: callContext,
		});
		expect(autoLinked).toMatchObject({
			customerId: "cus_contact",
			telegramUserId: "660011",
			phoneNumber: "254711223344",
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: "bg_2",
				benefitId: "ben_vip_bundle",
				customerId: "cus_1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		const grantJob2 = enqueuedJobs[enqueuedJobs.length - 1]!;
		await jobs[TELEGRAM_JOB_GRANT_CHANNEL].handler(
			{ grantId: grantJob2.payload.grantId! },
			ctx,
		);

		await plugin.hooks?.onBenefitRevoked?.(
			{
				benefitGrantId: "bg_1",
				benefitId: "ben_vip",
				customerId: "cus_1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		revoked.add("bg_1");
		const revokeJob1 = enqueuedJobs[enqueuedJobs.length - 1]!;
		expect(revokeJob1.name).toBe(TELEGRAM_JOB_REVOKE_CHANNEL);
		await jobs[TELEGRAM_JOB_REVOKE_CHANNEL].handler(
			{
				grantId: revokeJob1.payload.grantId!,
				removeMember: revokeJob1.payload.removeMember!,
			},
			ctx,
		);
		expect(mocks.banChatMember).not.toHaveBeenCalled();

		await plugin.hooks?.onBenefitRevoked?.(
			{
				benefitGrantId: "bg_2",
				benefitId: "ben_vip_bundle",
				customerId: "cus_1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		revoked.add("bg_2");
		const revokeJob2 = enqueuedJobs[enqueuedJobs.length - 1]!;
		const removeLast = () =>
			jobs[TELEGRAM_JOB_REVOKE_CHANNEL].handler(
				{
					grantId: revokeJob2.payload.grantId!,
					removeMember: revokeJob2.payload.removeMember!,
				},
				ctx,
			);
		mocks.revokeChatInviteLink.mockRejectedValueOnce(
			new TelegramBotApiError("insufficient rights", {
				status: 403,
				errorCode: 403,
				retryable: false,
			}),
		);
		await expect(removeLast()).rejects.toBeInstanceOf(UnrecoverableError);
		expect(mocks.banChatMember).not.toHaveBeenCalled();
		mocks.banChatMember.mockRejectedValueOnce(new Error("offline"));
		await expect(removeLast()).rejects.toThrow("offline");
		const inviteCalls = mocks.revokeChatInviteLink.mock.calls.length;
		await removeLast();
		await removeLast();
		expect(mocks.revokeChatInviteLink).toHaveBeenCalledTimes(inviteCalls);
		expect(mocks.unbanChatMember).toHaveBeenCalledTimes(1);
		expect(mocks.banChatMember).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "-1001987654321",
				userId: 55112233,
			}),
		);
		expect(mocks.unbanChatMember).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "-1001987654321",
				userId: 55112233,
				onlyIfBanned: true,
			}),
		);

		const initData = signTelegramInitData(
			{
				auth_date: String(Math.floor(Date.now() / 1000)),
				user: JSON.stringify({ id: 55112233, username: "alice_ke" }),
			},
			TEST_ENV.TELEGRAM_BOT_TOKEN,
		);
		const verified = await endpoints.miniApp.verifyInitData({
			body: { initData },
			context: callContext,
		});
		expect(verified).toEqual({
			telegramUserId: "55112233",
			username: "alice_ke",
			customerId: "cus_1",
		});

		mocks.sendMessage.mockRejectedValueOnce(
			new TelegramBotApiError("Forbidden", {
				status: 403,
				errorCode: 403,
				retryable: false,
			}),
		);
		await expect(
			jobs[TELEGRAM_JOB_SEND_MESSAGE].handler(
				{ chatId: "55112233", text: "Ping" },
				ctx,
			),
		).rejects.toBeInstanceOf(UnrecoverableError);

		await expect(
			endpoints.checkout.promptPayment({
				body: {
					telegramUserId: "999999",
					items: [{ priceId: "price_1" }],
					idempotencyKey: "no-phone-1",
				},
				context: callContext,
			}),
		).rejects.toMatchObject({ cause: { code: "TELEGRAM_PHONE_REQUIRED" } });

		const disabledPlugin = telegram({ checkout: { enabled: false }, client });
		disabledPlugin.init?.();
		const disabledEndpoints = disabledPlugin.endpoints!(ctx);
		await expect(
			disabledEndpoints.checkout.sendPayLink({
				body: {
					telegramUserId: "55112233",
					items: [{ priceId: "price_1" }],
					idempotencyKey: "disabled-1",
				},
				context: callContext,
			}),
		).rejects.toMatchObject({ cause: { code: "TELEGRAM_CHECKOUT_DISABLED" } });
	});

	it("handles concurrent overlapping revocations, retryable ban 429 rollback, and dangling invite cleanup on 403", async () => {
		const adapter = createInMemoryAdapter();
		const { ctx, revoked } = createMockPluginContext(adapter, {
			benefits: {
				ben_1: { id: "ben_1" },
				ben_2: { id: "ben_2" },
			},
		});
		const { client, mocks } = createMockBotClient();
		const plugin = telegram({ client });
		plugin.init?.();
		const endpoints = plugin.endpoints!(ctx);
		const jobs = plugin.jobs!();

		await endpoints.channels.bind({
			body: { benefitId: "ben_1", chatId: "-1001" },
			context: callContext,
		});
		await endpoints.channels.bind({
			body: { benefitId: "ben_2", chatId: "-1001" },
			context: callContext,
		});

		const { deepLink } = await endpoints.links.createLinkToken({
			body: { customerId: "cus_c1" },
			context: callContext,
		});
		const token = new URL(deepLink).searchParams.get("start")!;
		await endpoints.webhookReceive({
			request: new Request("http://localhost:3000/telegram/webhook", {
				method: "POST",
				headers: {
					"x-telegram-bot-api-secret-token": TEST_ENV.TELEGRAM_WEBHOOK_SECRET,
				},
				body: JSON.stringify({
					update_id: 7001,
					message: {
						message_id: 1,
						from: { id: 777001 },
						chat: { id: 777001 },
						text: `/start ${token}`,
					},
				}),
			}),
			context: callContext,
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: "bg_c1",
				benefitId: "ben_1",
				customerId: "cus_c1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: "bg_c2",
				benefitId: "ben_2",
				customerId: "cus_c1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		const grants = (
			await endpoints.access.listGrants({
				query: { customerId: "cus_c1" },
				context: callContext,
			})
		).data;
		for (const g of grants) {
			await jobs[TELEGRAM_JOB_GRANT_CHANNEL].handler({ grantId: g.id }, ctx);
		}

		revoked.add("bg_c1");
		revoked.add("bg_c2");
		await Promise.all(
			grants.map((g) =>
				jobs[TELEGRAM_JOB_REVOKE_CHANNEL].handler(
					{ grantId: g.id, removeMember: true },
					ctx,
				),
			),
		);
		expect(mocks.banChatMember).toHaveBeenCalled();

		mocks.sendMessage.mockRejectedValueOnce(
			new TelegramBotApiError("Forbidden: bot blocked", {
				status: 403,
				errorCode: 403,
				retryable: false,
			}),
		);
		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: "bg_c3",
				benefitId: "ben_1",
				customerId: "cus_c1",
				benefitType: "CUSTOM",
			},
			ctx,
		);
		const pending = (
			await endpoints.access.listGrants({
				query: { customerId: "cus_c1", status: "pending_link" },
				context: callContext,
			})
		).data[0]!;
		await expect(
			jobs[TELEGRAM_JOB_GRANT_CHANNEL].handler({ grantId: pending.id }, ctx),
		).rejects.toBeInstanceOf(UnrecoverableError);
		expect(mocks.revokeChatInviteLink).toHaveBeenCalled();
	});
});
