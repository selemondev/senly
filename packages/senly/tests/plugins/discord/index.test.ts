import type { BenefitFulfillmentStatus } from "@senly/shared";
import type { JobsOptions } from "bullmq";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { signBenefitPortalToken } from "@/core/benefits/benefit-portal-token";
import type {
	SenlyPluginContext,
	SenlyUsageAlertNotification,
} from "@/core/plugins";
import { discord } from "@/core/plugins/discord";
import type { DiscordClient } from "@/core/plugins/discord/types";
import { RetryUsageAlert } from "@/core/plugins/usage-alert-retry";
import type { BenefitOauthLinkResponse } from "@/core/schemas";
import { isSealed, openSecret, sealSecret } from "@/core/security/secret-box";
import type { InternalAdapter } from "@/core/types/context";
import { startFlow } from "@/test-support/oauth-flow";
import { type Fake, partialFake } from "@/test-support/partial-fake";
import { createStagedTransaction } from "@/test-support/staged-transaction";

const SECRET = "instance-secret-with-plenty-of-entropy-0123456789";
const CUSTOMER_ID = "cus_01923f3a7c2e70008000000000000001";
const PORTAL_SESSION_ID = "bps_01923f3a-7c2e-7000-8000-000000000001";
const PORTAL_EXPIRES_AT = 4_102_444_800;
const portalTokenFor = (customerSecret: string) =>
	signBenefitPortalToken(
		{ sessionId: PORTAL_SESSION_ID, expiresAt: PORTAL_EXPIRES_AT },
		customerSecret,
	);
const BENEFIT_ID = "ben_discord_0001";
const GRANT_ID = "bgr_discord_0001";
const FULFILLMENT_ID = "bfl_discord_0001";
const DISCORD_USER_ID = "discord-user-1";

const passthrough = createPaymentMiddleware(async () => ({}));

type ClientCalls = {
	exchangeCode: unknown[];
	getCurrentUser: unknown[];
	addGuildMember: unknown[];
	addGuildMemberRole: unknown[];
	removeGuildMemberRole: unknown[];
};

type FakeDiscordClient = {
	client: DiscordClient;
	calls: ClientCalls;
};

const makeFakeClient = (
	overrides: Partial<DiscordClient> = {},
): FakeDiscordClient => {
	const calls: ClientCalls = {
		exchangeCode: [],
		getCurrentUser: [],
		addGuildMember: [],
		addGuildMemberRole: [],
		removeGuildMemberRole: [],
	};
	const client: DiscordClient = {
		exchangeCode: async (input) => {
			calls.exchangeCode.push(input);
			return {
				access_token: "user-access-token",
				refresh_token: "user-refresh-token",
				expires_in: 604800,
				scope: "identify guilds.join",
			};
		},
		refreshToken: async () => ({
			access_token: "refreshed-access-token",
			refresh_token: "refreshed-refresh-token",
			expires_in: 604800,
			scope: "identify guilds.join",
		}),
		getCurrentUser: async (token) => {
			calls.getCurrentUser.push(token);
			return { id: DISCORD_USER_ID, username: "ada" };
		},
		addGuildMember: async (input) => {
			calls.addGuildMember.push(input);
			return { added: true };
		},
		addGuildMemberRole: async (input) => {
			calls.addGuildMemberRole.push(input);
		},
		removeGuildMemberRole: async (input) => {
			calls.removeGuildMemberRole.push(input);
		},
		...overrides,
	};
	return { client, calls };
};

type FulfillmentPatch = Parameters<
	InternalAdapter["updateBenefitFulfillmentStatusIfCurrent"]
>[2];
type OauthLinkUpsert = Parameters<InternalAdapter["upsertBenefitOauthLink"]>[0];
type CreateFulfillmentInput = Parameters<
	InternalAdapter["createBenefitFulfillment"]
>[0];
type RecordedEvent = Parameters<InternalAdapter["createEvent"]>[0];
type AdapterOverrides = Fake<SenlyPluginContext["internalAdapter"]>;

type EnqueuedJob = { name: string; payload: unknown; options?: JobsOptions };
type AdapterUpdate = {
	id: string;
	currentStatuses: BenefitFulfillmentStatus[];
	patch: FulfillmentPatch;
};

type CtxParts = {
	ctx: SenlyPluginContext;
	enqueued: EnqueuedJob[];
	updates: AdapterUpdate[];
	upserts: OauthLinkUpsert[];
	created: CreateFulfillmentInput[];
	events: RecordedEvent[];
	commits: string[][];
};

const FailedEventDataSchema = z.object({
	error: z.object({ message: z.string() }),
});

const buildCtx = (
	adapterOverrides: AdapterOverrides = {},
	{ failEventType }: { failEventType?: string } = {},
): CtxParts => {
	const enqueued: EnqueuedJob[] = [];
	const updates: AdapterUpdate[] = [];
	const upserts: OauthLinkUpsert[] = [];
	const created: CreateFulfillmentInput[] = [];
	const events: RecordedEvent[] = [];
	const tx = createStagedTransaction();
	let stateVersion = 0;

	const internalAdapter = partialFake<SenlyPluginContext["internalAdapter"]>({
		findPortalSessionById: async (_kind: string, id: string) =>
			id === PORTAL_SESSION_ID
				? {
						id,
						customer_id: CUSTOMER_ID,
						expires_at: PORTAL_EXPIRES_AT,
						revoked_at: null,
					}
				: null,
		findCustomerById: async (id: string) =>
			id === CUSTOMER_ID ? { id, deleted_at: null } : null,
		updateBenefitFulfillmentStatusIfCurrent: async (
			id: string,
			currentStatuses: BenefitFulfillmentStatus[],
			patch: FulfillmentPatch,
		) => {
			tx.write(`status:${patch.status}`, () =>
				updates.push({ id, currentStatuses, patch }),
			);
			return { id };
		},
		upsertBenefitOauthLink: async (input: OauthLinkUpsert) => {
			tx.write("upsert:link", () => upserts.push(input));
			return { id: "bol_0001" };
		},
		createBenefitFulfillment: async (input: CreateFulfillmentInput) => {
			created.push(input);
			return { id: FULFILLMENT_ID };
		},
		createEvent: async (input: RecordedEvent) => {
			if (input.type === failEventType) {
				throw new Error(`forced ${input.type} failure`);
			}
			tx.write(`event:${input.type}`, () => events.push(input));
			return { id: "evt_discord_0001" };
		},
		bumpCustomerStateVersion: async (customerId: string) => {
			tx.write(`bump:${customerId}`, () => {});
			stateVersion += 1;
			return stateVersion;
		},
		findBenefitGrantById: async (id: string) => ({
			id,
			benefit_id: BENEFIT_ID,
			customer_id: CUSTOMER_ID,
			status: "GRANTED",
		}),
		...adapterOverrides,
	});

	const ctx = partialFake<SenlyPluginContext>({
		pluginId: "discord",
		namespace: "discord",
		appName: "Test",
		baseURL: "https://host/api/billing",
		version: "2026-11-26",
		secret: SECRET,
		options: { version: "2026-11-26" },
		adapter: {
			transaction: (callback) =>
				tx.adapter.transaction(() =>
					callback(partialFake<Parameters<typeof callback>[0]>({})),
				),
		},
		internalAdapter,
		runtimeEvents: { emit: <T>(event: T) => event },
		logger: {
			set() {},
			debug() {},
			info() {},
			warn() {},
			error() {},
		},
		rateLimit: () => passthrough,
		jobs: {
			enqueue: async <Payload>(
				name: string,
				payload: Payload,
				options?: JobsOptions,
			) => {
				enqueued.push({ name, payload, options });
				return null;
			},
		},
	});

	return {
		ctx,
		enqueued,
		updates,
		upserts,
		created,
		events,
		commits: tx.commits,
	};
};

const discordBenefit = (props: { guild_id?: string; role_id?: string }) => ({
	id: BENEFIT_ID,
	type: "DISCORD" as const,
	slug: "discord",
	name: "Community",
	properties: props,
});

describe("Discord usage alerts", () => {
	const options = { clientId: "app", clientSecret: "secret", botToken: "bot" };
	const event = partialFake<SenlyUsageAlertNotification>({
		customerId: CUSTOMER_ID,
		idempotencyKey: "alert-1",
		signal: new AbortController().signal,
		text: "8 of 10 units used.",
	});

	it("keeps clients with only guild operations out of the notification channels", () => {
		expect(
			discord({ ...options, client: makeFakeClient().client }).usageAlert,
		).toBeUndefined();
	});

	it("sends only to the current customer's linked Discord account", async () => {
		const recipients: string[] = [];
		const { client } = makeFakeClient({
			async sendDirectMessage({ userId }) {
				recipients.push(userId);
			},
		});
		const deliver = discord({ ...options, client }).usageAlert;
		if (!deliver) throw new Error("Missing Discord delivery");
		let link: Fake<BenefitOauthLinkResponse> | null = null;
		const { ctx } = buildCtx({
			findBenefitOauthLink: async (customerId, provider) =>
				customerId === CUSTOMER_ID && provider === "DISCORD" ? link : null,
		});
		await deliver(event, ctx);
		link = {
			provider: "DISCORD",
			customer_id: "cus_elsewhere",
			external_id: "923456789012345678",
		};
		await deliver(event, ctx);
		link = { ...link, customer_id: CUSTOMER_ID, external_id: "invalid" };
		await deliver(event, ctx);
		link = { ...link, external_id: "123456789012345678" };
		await deliver(event, ctx);
		expect(recipients).toEqual(["123456789012345678"]);
	});

	it("retries a failed recipient lookup unless the alert was canceled", async () => {
		const { client } = makeFakeClient({
			async sendDirectMessage() {
				throw new Error("Missing Discord recipient");
			},
		});
		const deliver = discord({ ...options, client }).usageAlert;
		if (!deliver) throw new Error("Missing Discord delivery");
		const controller = new AbortController();
		const { ctx } = buildCtx({
			async findBenefitOauthLink() {
				throw new Error("Link store unavailable");
			},
		});
		await expect(deliver(event, ctx)).rejects.toBeInstanceOf(RetryUsageAlert);
		const pending = deliver({ ...event, signal: controller.signal }, ctx);
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	});
});

describe("discord oauthCallback", () => {
	it("seals both tokens, upserts the link (never plaintext), and re-enqueues delivery", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, enqueued, upserts } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [
				{
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "DISCORD",
					status: "PENDING",
				},
			],
			findBenefitGrantById: async (id: string) =>
				id === GRANT_ID
					? {
							id: GRANT_ID,
							benefit_id: BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED",
						}
					: null,
		});

		const plugin = discord({
			clientId: "client-123",
			clientSecret: "secret-abc",
			botToken: "bot-token",
			client,
		});

		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Discord endpoints");
		const endpoint = endpointTree.oauthCallback;
		const res = await endpoint({
			query: { code: "auth-code", state },
			headers,
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(res instanceof Response)) {
			throw new TypeError("expected Response");
		}

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?connected=discord`,
		);

		expect(calls.exchangeCode).toHaveLength(1);
		expect(calls.getCurrentUser).toEqual(["user-access-token"]);

		expect(upserts).toHaveLength(1);
		const link = upserts[0];
		if (!link?.access_token || !link.refresh_token) {
			throw new Error("expected sealed OAuth link upsert");
		}
		expect(link.external_id).toBe(DISCORD_USER_ID);
		expect(isSealed(link.access_token)).toBe(true);
		expect(isSealed(link.refresh_token)).toBe(true);
		expect(link.access_token).not.toBe("user-access-token");
		expect(link.refresh_token).not.toBe("user-refresh-token");
		expect(openSecret(link.access_token, SECRET)).toBe("user-access-token");
		expect(openSecret(link.refresh_token, SECRET)).toBe("user-refresh-token");

		const deliver = enqueued.find((j) => j.name === "deliver");
		expect(deliver?.payload).toMatchObject({
			benefitGrantId: GRANT_ID,
			benefitId: BENEFIT_ID,
			customerId: CUSTOMER_ID,
		});
	});

	it("re-enqueues a FAILED fulfillment on reconnect (the customer Retry path)", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [
				{
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "DISCORD",
					status: "FAILED",
				},
			],
			findBenefitGrantById: async (id: string) =>
				id === GRANT_ID
					? {
							id: GRANT_ID,
							benefit_id: BENEFIT_ID,
							customer_id: CUSTOMER_ID,
							status: "GRANTED",
						}
					: null,
		});

		const plugin = discord({
			clientId: "client-123",
			clientSecret: "secret-abc",
			botToken: "bot-token",
			client,
		});
		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Discord endpoints");
		const endpoint = endpointTree.oauthCallback;
		await endpoint({
			query: { code: "auth-code", state },
			headers,
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});

		const deliver = enqueued.find((j) => j.name === "deliver");
		expect(deliver?.payload).toMatchObject({
			benefitGrantId: GRANT_ID,
			customerId: CUSTOMER_ID,
		});
	});

	it("does not re-enqueue delivery for a fulfillment whose grant was revoked", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, upserts } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [
				{
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "DISCORD",
					status: "FAILED",
				},
			],
			findBenefitGrantById: async (id: string) => ({
				id,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				status: "REVOKED",
			}),
		});

		const plugin = discord({
			clientId: "client-123",
			clientSecret: "secret-abc",
			botToken: "bot-token",
			client,
		});
		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Discord endpoints");
		const res = await endpointTree.oauthCallback({
			query: { code: "auth-code", state },
			headers,
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(res instanceof Response)) {
			throw new TypeError("expected Response");
		}

		expect(res.status).toBe(302);
		expect(upserts).toHaveLength(1);
		expect(enqueued.filter((j) => j.name === "deliver")).toHaveLength(0);
	});

	it("commits the link and one customer.state_changed in one transaction", async () => {
		const { client } = makeFakeClient();
		const { ctx, commits, events } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [],
		});
		const plugin = discord({
			clientId: "client-123",
			clientSecret: "secret-abc",
			botToken: "bot-token",
			client,
		});
		const portalToken = portalTokenFor(SECRET);
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Discord endpoints");
		const res = await endpointTree.oauthCallback({
			query: { code: "auth-code", state },
			headers,
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(res instanceof Response)) {
			throw new TypeError("expected Response");
		}

		expect(res.status).toBe(302);
		expect(commits).toEqual([
			[`bump:${CUSTOMER_ID}`, "event:customer.state_changed", "upsert:link"],
		]);
		expect(events).toEqual([
			expect.objectContaining({
				type: "customer.state_changed",
				data: { customer_id: CUSTOMER_ID, version: 1 },
			}),
		]);
	});

	it("rejects a tampered/forged state with 400 and never upserts", async () => {
		const { client } = makeFakeClient();
		const { ctx, upserts } = buildCtx();
		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});

		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Discord endpoints");
		const endpoint = endpointTree.oauthCallback;
		const res = await endpoint({
			query: { code: "auth-code", state: "not-a-valid-signed-state" },
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(res instanceof Response)) {
			throw new TypeError("expected Response");
		}

		expect(res.status).toBe(400);
		expect(upserts).toHaveLength(0);
	});
});

describe("Discord OAuth browser binding", () => {
	const setup = () => {
		const { client, calls } = makeFakeClient();
		const { ctx, upserts } = buildCtx({
			findBenefitFulfillmentsByCustomer: async () => [],
		});
		const plugin = discord({
			clientId: "client-123",
			clientSecret: "secret-abc",
			botToken: "bot-token",
			client,
		});
		const endpointTree = plugin.endpoints?.(ctx);
		if (!endpointTree) throw new Error("missing Discord endpoints");
		const portalToken = portalTokenFor(SECRET);
		const callback = async (
			state: string,
			headers?: Headers,
			code: string | null = "auth-code",
		): Promise<Response> => {
			const res = await endpointTree.oauthCallback({
				query: { code: code ?? undefined, state },
				headers,
				context: { options: { version: "2026-11-26" } },
				asResponse: true,
			});
			if (!(res instanceof Response)) {
				throw new TypeError("expected Response");
			}
			return res;
		};
		return { endpointTree, portalToken, callback, calls, upserts };
	};

	it("sets a nonce cookie on connect and signs a state that only that cookie completes", async () => {
		const { endpointTree, portalToken, callback, upserts } = setup();
		const res = await endpointTree.connect({
			query: { token: portalToken },
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(res instanceof Response)) {
			throw new TypeError("expected Response");
		}

		expect(res.status).toBe(302);
		const setCookie = res.headers.get("Set-Cookie") ?? "";
		expect(setCookie).toMatch(/^senly_oauth_discord=[\w-]{20,};/);
		expect(setCookie).toContain("HttpOnly");
		expect(setCookie).toContain("Secure");
		expect(setCookie).toContain("SameSite=Lax");
		expect(setCookie).toContain("Path=/api/billing/discord/oauth/callback");
		const state = new URL(res.headers.get("Location") ?? "").searchParams.get(
			"state",
		);
		expect(state).toBeTruthy();

		const cookie = setCookie.split(";")[0] ?? "";
		const replay = await callback(state ?? "", new Headers());
		expect(replay.status).toBe(400);
		expect(upserts).toHaveLength(0);

		const original = await callback(state ?? "", new Headers({ cookie }));
		expect(original.status).toBe(302);
		expect(upserts).toHaveLength(1);
	});

	it("rejects a valid state replayed from a browser without the cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const { state } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, new Headers());

		expect(res.status).toBe(400);
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
		expect(res.headers.get("Set-Cookie")).toBeNull();
	});

	it("rejects a valid state replayed from a browser holding another flow's cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const nowSeconds = Math.floor(Date.now() / 1000);
		const victim = startFlow(
			{ portalToken, provider: "DISCORD", nowSeconds },
			SECRET,
		);
		const attacker = startFlow(
			{ portalToken, provider: "DISCORD", nowSeconds },
			SECRET,
		);

		const res = await callback(victim.state, attacker.headers);

		expect(res.status).toBe(400);
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
	});

	it("completes for the original browser and clears the nonce cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, headers);

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?connected=discord`,
		);
		expect(res.headers.get("Set-Cookie")).toMatch(
			/^senly_oauth_discord=; Max-Age=0;/,
		);
		expect(calls.exchangeCode).toHaveLength(1);
		expect(upserts).toHaveLength(1);
	});
	it("leaves the cookie alone when the state is garbage", async () => {
		const { callback, calls, upserts } = setup();

		const res = await callback(
			"not-a-valid-signed-state",
			new Headers({ cookie: "senly_oauth_discord=in-flight-nonce" }),
		);

		expect(res.status).toBe(400);
		expect(res.headers.get("Set-Cookie")).toBeNull();
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
	});

	it("redirects a provider denial to the connect-failed page and clears the cookie", async () => {
		const { portalToken, callback, calls, upserts } = setup();
		const { state, headers } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, headers, null);

		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			`https://host/benefits/${portalToken}?error=discord_connect_failed`,
		);
		expect(res.headers.get("Set-Cookie")).toMatch(
			/^senly_oauth_discord=; Max-Age=0;/,
		);
		expect(calls.exchangeCode).toHaveLength(0);
		expect(upserts).toHaveLength(0);
	});

	it("rejects a provider denial whose state does not match the browser", async () => {
		const { portalToken, callback } = setup();
		const { state } = startFlow(
			{
				portalToken,
				provider: "DISCORD",
				nowSeconds: Math.floor(Date.now() / 1000),
			},
			SECRET,
		);

		const res = await callback(state, new Headers(), null);

		expect(res.status).toBe(400);
		expect(res.headers.get("Set-Cookie")).toBeNull();
	});
});

describe("discord deliver job", () => {
	it("removes terminal jobs so the OAuth-connect / sweep re-enqueue is not deduped away", () => {
		const plugin = discord({ clientId: "c", clientSecret: "s", botToken: "b" });
		const jobs = plugin.jobs?.();
		expect(jobs?.deliver.options?.removeOnComplete).toBe(true);
		expect(jobs?.deliver.options?.removeOnFail).toBe(true);
	});

	it("never adds the guild member when the grant was revoked", async () => {
		const { client, calls } = makeFakeClient();
		const sealedAccess = sealSecret("user-access-token", SECRET);
		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () =>
				discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "DISCORD",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitGrantById: async (id: string) => ({
				id,
				benefit_id: BENEFIT_ID,
				customer_id: CUSTOMER_ID,
				status: "REVOKED",
			}),
			findBenefitOauthLink: async () => ({
				id: "bol_0001",
				customer_id: CUSTOMER_ID,
				provider: "DISCORD",
				external_id: DISCORD_USER_ID,
				access_token: sealedAccess,
			}),
		});

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "bot-token",
			client,
		});
		await plugin.jobs?.().deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addGuildMember).toHaveLength(0);
		expect(calls.addGuildMemberRole).toHaveLength(0);
		expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeUndefined();
		expect(events).toHaveLength(0);
	});

	it("adds the guild member + role and marks the fulfillment DELIVERED", async () => {
		const { client, calls } = makeFakeClient();
		const sealedAccess = (
			await import("@/core/security/secret-box")
		).sealSecret("user-access-token", SECRET);

		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () =>
				discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "DISCORD",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitOauthLink: async () => ({
				id: "bol_0001",
				customer_id: CUSTOMER_ID,
				provider: "DISCORD",
				external_id: DISCORD_USER_ID,
				access_token: sealedAccess,
			}),
		});

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "bot-token",
			client,
		});
		await plugin.jobs?.().deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addGuildMember).toHaveLength(1);
		expect(calls.addGuildMember[0]).toMatchObject({
			guildId: "guild-1",
			userId: DISCORD_USER_ID,
			accessToken: "user-access-token",
			roles: ["role-1"],
		});
		expect(calls.addGuildMemberRole).toHaveLength(1);

		const delivered = updates.find((u) => u.patch.status === "DELIVERED");
		expect(delivered).toBeDefined();
		expect(delivered?.currentStatuses).toEqual([
			"PENDING",
			"REVOCATION_REQUIRED",
			"FAILED",
		]);
		expect(delivered?.patch.external_ref).toBe(DISCORD_USER_ID);

		const deliveredEvent = events.find(
			(e) => e.type === "benefit_fulfillment.delivered",
		);
		expect(deliveredEvent).toBeDefined();
		expect(deliveredEvent?.object_type).toBe("benefit_fulfillment");
		expect(deliveredEvent?.object_id).toBe(FULFILLMENT_ID);
	});

	it("leaves the fulfillment PENDING and makes no API call when unlinked", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates } = buildCtx({
			findBenefitById: async () =>
				discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "DISCORD",
				status: "PENDING",
				attempts: 0,
			}),
			findBenefitOauthLink: async () => null,
		});

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});
		await plugin.jobs?.().deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addGuildMember).toHaveLength(0);
		expect(updates).toHaveLength(0);
	});

	it("marks the fulfillment FAILED and rethrows when the API call throws", async () => {
		const sealedAccess = (
			await import("@/core/security/secret-box")
		).sealSecret("user-access-token", SECRET);
		const { client } = makeFakeClient({
			addGuildMember: async () => {
				throw new Error("discord api 500");
			},
		});

		const { ctx, updates, events } = buildCtx({
			findBenefitById: async () =>
				discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "DISCORD",
				status: "PENDING",
				attempts: 1,
			}),
			findBenefitOauthLink: async () => ({
				id: "bol_0001",
				customer_id: CUSTOMER_ID,
				provider: "DISCORD",
				external_id: DISCORD_USER_ID,
				access_token: sealedAccess,
			}),
		});

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});

		await expect(
			plugin.jobs?.().deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				ctx,
			),
		).rejects.toThrow("discord api 500");

		const failed = updates.find((u) => u.patch.status === "FAILED");
		expect(failed).toBeDefined();
		expect(failed?.currentStatuses).toEqual(["PENDING"]);
		expect(failed?.patch.attempts).toBe(2);
		expect(failed?.patch.last_error).toContain("discord api 500");

		const failedEvent = events.find(
			(e) => e.type === "benefit_fulfillment.failed",
		);
		expect(failedEvent).toBeDefined();
		expect(failedEvent?.object_id).toBe(FULFILLMENT_ID);
		expect(
			FailedEventDataSchema.parse(failedEvent?.data).error.message,
		).toContain("discord api 500");
	});

	describe("expired access token", () => {
		type OauthLinkFixture = Fake<BenefitOauthLinkResponse>;
		const expiredLink = (
			overrides: OauthLinkFixture = {},
		): OauthLinkFixture => ({
			id: "bol_0001",
			customer_id: CUSTOMER_ID,
			provider: "DISCORD",
			external_id: DISCORD_USER_ID,
			external_username: "ada",
			scopes: "identify guilds.join",
			access_token: sealSecret("stale-access-token", SECRET),
			refresh_token: sealSecret("stored-refresh-token", SECRET),
			expires_at: Math.floor(Date.now() / 1000) - 3600,
			...overrides,
		});
		const payload = {
			benefitGrantId: GRANT_ID,
			benefitId: BENEFIT_ID,
			customerId: CUSTOMER_ID,
		};
		const contextFor = (link: OauthLinkFixture) =>
			buildCtx({
				findBenefitById: async () =>
					discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
				findBenefitFulfillmentByGrantAndProvider: async () => ({
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "DISCORD",
					status: "PENDING",
					attempts: 0,
				}),
				findBenefitOauthLink: async () => link,
			});

		it("swaps the stored refresh token for a new access token before adding the member", async () => {
			const refreshCalls: unknown[] = [];
			const { client, calls } = makeFakeClient({
				refreshToken: async (input) => {
					refreshCalls.push(input);
					return {
						access_token: "fresh-access-token",
						refresh_token: "fresh-refresh-token",
						expires_in: 604800,
						scope: "identify guilds.join",
					};
				},
			});
			const { ctx, updates, upserts } = contextFor(expiredLink());

			const plugin = discord({
				clientId: "client-id",
				clientSecret: "client-secret",
				botToken: "bot-token",
				client,
			});
			await plugin.jobs?.().deliver.handler(payload, ctx);

			expect(refreshCalls).toEqual([
				{
					refreshToken: "stored-refresh-token",
					clientId: "client-id",
					clientSecret: "client-secret",
				},
			]);
			expect(calls.addGuildMember[0]).toMatchObject({
				accessToken: "fresh-access-token",
			});
			expect(upserts).toHaveLength(1);
			const saved = upserts[0];
			if (!saved?.access_token || !saved.refresh_token || !saved.expires_at) {
				throw new Error("expected refreshed OAuth link upsert");
			}
			expect(isSealed(saved.access_token)).toBe(true);
			expect(isSealed(saved.refresh_token)).toBe(true);
			expect(openSecret(saved.access_token, SECRET)).toBe("fresh-access-token");
			expect(openSecret(saved.refresh_token, SECRET)).toBe(
				"fresh-refresh-token",
			);
			expect(saved.expires_at.getTime()).toBeGreaterThan(Date.now());
			expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeDefined();
		});

		it("leaves a token that is still valid alone", async () => {
			const refreshCalls: unknown[] = [];
			const { client, calls } = makeFakeClient({
				refreshToken: async (input) => {
					refreshCalls.push(input);
					throw new Error("must not refresh");
				},
			});
			const { ctx, upserts } = contextFor(
				expiredLink({
					access_token: sealSecret("live-access-token", SECRET),
					expires_at: Math.floor(Date.now() / 1000) + 3600,
				}),
			);

			const plugin = discord({
				clientId: "c",
				clientSecret: "s",
				botToken: "b",
				client,
			});
			await plugin.jobs?.().deliver.handler(payload, ctx);

			expect(refreshCalls).toHaveLength(0);
			expect(upserts).toHaveLength(0);
			expect(calls.addGuildMember[0]).toMatchObject({
				accessToken: "live-access-token",
			});
		});

		it("marks the fulfillment FAILED naming the expired link when Discord rejects the refresh", async () => {
			const { client, calls } = makeFakeClient({
				refreshToken: async () => {
					throw new Error("invalid_grant");
				},
			});
			const { ctx, updates, upserts } = contextFor(expiredLink());

			const plugin = discord({
				clientId: "c",
				clientSecret: "s",
				botToken: "b",
				client,
			});

			await expect(
				plugin.jobs?.().deliver.handler(payload, ctx),
			).rejects.toThrow("Discord link expired");

			expect(calls.addGuildMember).toHaveLength(0);
			expect(upserts).toHaveLength(0);
			const failed = updates.find((u) => u.patch.status === "FAILED");
			expect(failed?.patch.last_error).toContain("Discord link expired");
			expect(failed?.patch.last_error).toContain("invalid_grant");
		});

		it("marks the fulfillment FAILED when an expired link stores no refresh token", async () => {
			const { client, calls } = makeFakeClient();
			const { ctx, updates } = contextFor(expiredLink({ refresh_token: null }));

			const plugin = discord({
				clientId: "c",
				clientSecret: "s",
				botToken: "b",
				client,
			});

			await expect(
				plugin.jobs?.().deliver.handler(payload, ctx),
			).rejects.toThrow("no refresh token stored");

			expect(calls.addGuildMember).toHaveLength(0);
			const failed = updates.find((u) => u.patch.status === "FAILED");
			expect(failed?.patch.last_error).toContain("Discord link expired");
		});
	});

	it("is a no-op when the fulfillment is already DELIVERED", async () => {
		const { client, calls } = makeFakeClient();
		const { ctx, updates } = buildCtx({
			findBenefitById: async () =>
				discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				benefit_grant_id: GRANT_ID,
				provider: "DISCORD",
				status: "DELIVERED",
				attempts: 0,
			}),
			findBenefitOauthLink: async () => ({ external_id: DISCORD_USER_ID }),
		});

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});
		await plugin.jobs?.().deliver.handler(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
			},
			ctx,
		);

		expect(calls.addGuildMember).toHaveLength(0);
		expect(updates).toHaveLength(0);
	});
});

describe("discord deliver job transactions", () => {
	const linkedDeliver = (
		clientOverrides: Partial<DiscordClient> = {},
		adapterOverrides: AdapterOverrides = {},
		failEventType?: string,
	) => {
		const { client } = makeFakeClient(clientOverrides);
		const parts = buildCtx(
			{
				findBenefitById: async () =>
					discordBenefit({ guild_id: "guild-1", role_id: "role-1" }),
				findBenefitFulfillmentByGrantAndProvider: async () => ({
					id: FULFILLMENT_ID,
					benefit_grant_id: GRANT_ID,
					provider: "DISCORD",
					status: "PENDING",
					attempts: 0,
				}),
				findBenefitOauthLink: async () => ({
					id: "bol_0001",
					customer_id: CUSTOMER_ID,
					provider: "DISCORD",
					external_id: DISCORD_USER_ID,
					access_token: sealSecret("user-access-token", SECRET),
				}),
				...adapterOverrides,
			},
			{ failEventType },
		);
		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});
		const run = async () =>
			plugin.jobs?.().deliver.handler(
				{
					benefitGrantId: GRANT_ID,
					benefitId: BENEFIT_ID,
					customerId: CUSTOMER_ID,
				},
				parts.ctx,
			);
		return { ...parts, run };
	};

	const apiDown = {
		addGuildMember: async (): Promise<never> => {
			throw new Error("discord api 500");
		},
	};

	it("commits the DELIVERED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits, events } = linkedDeliver();

		await run();

		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:DELIVERED",
				"event:benefit_fulfillment.delivered",
			],
		]);
		expect(
			events.find((e) => e.type === "customer.state_changed"),
		).toMatchObject({
			object_type: "customer",
			object_id: CUSTOMER_ID,
			data: { customer_id: CUSTOMER_ID, version: 1 },
		});
	});

	it("commits the FAILED CAS, its event and one customer.state_changed in one transaction", async () => {
		const { run, commits } = linkedDeliver(apiDown);

		await expect(run()).rejects.toThrow("discord api 500");

		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:FAILED",
				"event:benefit_fulfillment.failed",
			],
		]);
	});

	it("rolls back the DELIVERED CAS when the event write after it fails", async () => {
		const { run, commits, updates } = linkedDeliver(
			{},
			{},
			"benefit_fulfillment.delivered",
		);

		await expect(run()).rejects.toThrow(
			"forced benefit_fulfillment.delivered failure",
		);

		expect(updates.find((u) => u.patch.status === "DELIVERED")).toBeUndefined();
		expect(commits).toEqual([
			[
				`bump:${CUSTOMER_ID}`,
				"event:customer.state_changed",
				"status:FAILED",
				"event:benefit_fulfillment.failed",
			],
		]);
		expect(updates[0]?.patch.last_error).toBe(
			"forced benefit_fulfillment.delivered failure",
		);
	});

	it("rolls back the FAILED CAS when the event write after it fails and rethrows the delivery error", async () => {
		const { run, commits, updates, events } = linkedDeliver(
			apiDown,
			{},
			"benefit_fulfillment.failed",
		);

		await expect(run()).rejects.toThrow("discord api 500");

		expect(commits).toEqual([]);
		expect(updates).toEqual([]);
		expect(events).toEqual([]);
	});

	it("writes no event and no state change when another run moved the fulfillment first", async () => {
		const { run, commits, events } = linkedDeliver(
			{},
			{ updateBenefitFulfillmentStatusIfCurrent: async () => null },
		);

		await run();

		expect(commits).toEqual([]);
		expect(events).toEqual([]);
	});
});

describe("discord revoke job", () => {
	const revoke = (
		overrides: Partial<DiscordClient> = {},
		adapter: AdapterOverrides = {},
	) => {
		const { client, calls } = makeFakeClient(overrides);
		const parts = buildCtx({
			findBenefitGrantById: async () => ({
				id: GRANT_ID,
				customer_id: CUSTOMER_ID,
				status: "REVOKED",
			}),
			findBenefitFulfillmentByGrantAndProvider: async () => ({
				id: FULFILLMENT_ID,
				status: "PENDING",
				attempts: 0,
				delivered_at: 123,
				external_ref: DISCORD_USER_ID,
				metadata: { guild_id: "guild-1", role_id: "role-1" },
			}),
			findBenefitOauthLink: async () => ({ external_id: "different" }),
			...adapter,
		});
		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "bot-token",
			client,
		});
		return {
			...parts,
			calls,
			run: () =>
				plugin.jobs?.().revoke.handler(
					{
						benefitGrantId: GRANT_ID,
						benefitId: BENEFIT_ID,
						customerId: CUSTOMER_ID,
					},
					parts.ctx,
				),
		};
	};
	it("removes the delivered role for the original member after relinking", async () => {
		const { run, calls, updates } = revoke();
		await run();
		expect(calls.removeGuildMemberRole).toEqual([
			{
				guildId: "guild-1",
				userId: DISCORD_USER_ID,
				roleId: "role-1",
				botToken: "bot-token",
			},
		]);
		expect(updates[0]?.patch.metadata?.revocation_result).toBe("removed");
	});
	it("schedules repair if access was granted again during removal", async () => {
		let active = false;
		const { run, updates } = revoke(
			{
				removeGuildMemberRole: async () => {
					active = true;
				},
			},
			{
				findBenefitGrantById: async () => ({
					id: GRANT_ID,
					customer_id: CUSTOMER_ID,
					status: active ? "GRANTED" : "REVOKED",
				}),
			},
		);
		await run();
		expect(updates.map((update) => update.patch.status)).toEqual(["PENDING"]);
	});
	it("records transient errors and rethrows for retry", async () => {
		const { run, updates } = revoke({
			removeGuildMemberRole: async () => {
				throw new Error("unavailable");
			},
		});
		await expect(run()).rejects.toThrow("unavailable");
		expect(updates[0]?.patch).toMatchObject({
			status: "FAILED",
			attempts: 1,
			last_error: "Revoke failed: unavailable",
		});
	});
	it("requires manual removal when the original target is unavailable", async () => {
		const { run, calls, updates, events } = revoke(
			{},
			{
				findBenefitFulfillmentByGrantAndProvider: async () => ({
					id: FULFILLMENT_ID,
					status: "PENDING",
					attempts: 0,
					delivered_at: 123,
				}),
			},
		);
		await run();
		expect(updates[0]?.patch.status).toBe("REVOCATION_REQUIRED");
		expect(calls.removeGuildMemberRole).toHaveLength(0);
		expect(
			events.some(
				(event) => event.type === "benefit_grant.manual_revocation_required",
			),
		).toBe(true);
	});
	it("skips a stale removal after regrant", async () => {
		const { run, calls } = revoke(
			{},
			{ findBenefitGrantById: async () => ({ status: "GRANTED" }) },
		);
		await run();
		expect(calls.removeGuildMemberRole).toHaveLength(0);
	});
	it("skips replay after confirmed removal", async () => {
		const { run, calls } = revoke(
			{},
			{
				findBenefitFulfillmentByGrantAndProvider: async () => ({
					id: FULFILLMENT_ID,
					status: "DELIVERED",
					metadata: { revocation_result: "removed" },
				}),
			},
		);
		await run();
		expect(calls.removeGuildMemberRole).toHaveLength(0);
	});
});
describe("discord onBenefitGranted hook", () => {
	it("creates a PENDING fulfillment and enqueues deliver for DISCORD benefits", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, created } = buildCtx({
			findBenefitFulfillmentByGrantAndProvider: async () => null,
		});

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "DISCORD",
			},
			ctx,
		);

		expect(created).toHaveLength(1);
		const deliver = enqueued.find((j) => j.name === "deliver");
		expect(deliver?.options).toMatchObject({
			jobId: `discord-deliver-${GRANT_ID}`,
			attempts: 5,
		});
	});

	it("ignores non-DISCORD benefits", async () => {
		const { client } = makeFakeClient();
		const { ctx, enqueued, created } = buildCtx();

		const plugin = discord({
			clientId: "c",
			clientSecret: "s",
			botToken: "b",
			client,
		});

		await plugin.hooks?.onBenefitGranted?.(
			{
				benefitGrantId: GRANT_ID,
				benefitId: BENEFIT_ID,
				customerId: CUSTOMER_ID,
				benefitType: "LICENSE_KEYS",
			},
			ctx,
		);

		expect(created).toHaveLength(0);
		expect(enqueued).toHaveLength(0);
	});
});
