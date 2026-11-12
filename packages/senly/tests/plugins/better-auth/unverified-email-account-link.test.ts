import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { SenlyPluginContext } from "@/core/plugins";
import { betterAuth } from "@/core/plugins/better-auth";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
import { SenlyPluginError } from "@/core/plugins/errors";
import type { DBAdapter } from "@/core/types/db/adapter";

type Customer = { id: string; email: string; first_name: string };
type LinkRow = {
	id: string;
	auth_provider: string;
	auth_subject_id: string;
	customer_id: string;
};

const victim: Customer = {
	id: "cus_victim",
	email: "wanjiku@example.co.ke",
	first_name: "Wanjiku",
};

const sessionFor = (user: {
	id: string;
	email: string;
	name: string;
	emailVerified: boolean;
}): BetterAuthLike =>
	({
		api: {
			getSession: async () => ({
				user,
				session: { id: `session_${user.id}`, expiresAt: null },
			}),
		},
	}) as unknown as BetterAuthLike;

const buildContext = (links: LinkRow[]) => {
	const customers = new Map<string, Customer>([[victim.id, { ...victim }]]);
	const adapter = {
		findOne: async ({
			where,
		}: {
			where: { field: string; value: unknown }[];
		}) =>
			links.find((link) =>
				where.every(
					(clause) =>
						link[clause.field as keyof LinkRow] === String(clause.value),
				),
			) ?? null,
		create: async ({ data }: { data: Omit<LinkRow, "id"> }) => {
			const row = { id: `link_${links.length + 1}`, ...data };
			links.push(row);
			return row;
		},
	} as unknown as DBAdapter;
	adapter.transaction = async (callback) => callback(adapter);
	const passthrough = createPaymentMiddleware(async () => ({}));
	const ctx = {
		adapter,
		internalAdapter: {
			findCustomerByEmail: async (email: string) =>
				[...customers.values()].find(
					(customer) => customer.email === email.toLowerCase(),
				) ?? null,
			findCustomerById: async (id: string) => customers.get(id) ?? null,
			createCustomer: async (input: { email: string; first_name: string }) => {
				const created = { id: "cus_new", ...input };
				customers.set(created.id, created);
				return created;
			},
			updateCustomer: async (id: string, patch: Partial<Customer>) => {
				const next = { ...(customers.get(id) as Customer), ...patch };
				customers.set(id, next);
				return next;
			},
		},
		events: { emit: async () => ({}) },
		lifecycle: {
			customerCreated: async () => {},
			customerResolved: async () => {},
		},
		rateLimit: () => passthrough,
		logger: { warn: () => {}, debug: () => {} },
	} as unknown as SenlyPluginContext;
	return { ctx, customers };
};

const call = async (
	auth: BetterAuthLike,
	ctx: SenlyPluginContext,
	name: "requireCustomer" | "getCustomer",
) => {
	const endpoints = betterAuth({ auth }).endpoints?.(ctx);
	if (!endpoints) throw new Error("missing Better Auth endpoints");
	const endpoint = endpoints[name] as unknown as (
		input: Record<string, unknown>,
	) => Promise<unknown>;
	try {
		const response = (await endpoint({
			headers: new Headers(),
			context: { options: { version: "2026-08-27" } },
			asResponse: true,
		})) as Response;
		// SAFETY: both endpoints answer `{ customer }` with a nullable customer.
		const body = (await response.json()) as { customer: Customer | null };
		return {
			status: response.status,
			code: null,
			customerId: body.customer?.id ?? null,
		};
	} catch (error) {
		const cause = error instanceof Error ? error.cause : null;
		if (!(cause instanceof SenlyPluginError)) throw error;
		return { status: cause.statusCode, code: cause.code, customerId: null };
	}
};

describe("better-auth links a subject to a customer only through a verified email", () => {
	it("a sign-up with an unverified email equal to an existing customer's email is not linked to that customer", async () => {
		const links: LinkRow[] = [];
		const { ctx, customers } = buildContext(links);
		const attacker = sessionFor({
			id: "auth_attacker",
			email: victim.email,
			name: "Mallory",
			emailVerified: false,
		});

		const resolved = await call(attacker, ctx, "requireCustomer");

		expect(resolved).toMatchObject({
			status: 403,
			code: "BETTER_AUTH_EMAIL_NOT_VERIFIED",
		});
		expect(links).toEqual([]);
		expect([...customers.keys()]).toEqual([victim.id]);
	});

	it("a sign-up with an unverified email that matches no customer is refused and creates no customer or link", async () => {
		const links: LinkRow[] = [];
		const { ctx, customers } = buildContext(links);
		const stranger = sessionFor({
			id: "auth_stranger",
			email: "stranger@example.co.ke",
			name: "Stranger",
			emailVerified: false,
		});

		const resolved = await call(stranger, ctx, "requireCustomer");

		expect(resolved).toMatchObject({
			status: 403,
			code: "BETTER_AUTH_EMAIL_NOT_VERIFIED",
		});
		expect(links).toEqual([]);
		expect([...customers.keys()]).toEqual([victim.id]);
	});

	it("a linked subject whose session email is unverified does not overwrite the customer's email", async () => {
		const links: LinkRow[] = [
			{
				id: "link_1",
				auth_provider: "better-auth",
				auth_subject_id: "auth_wanjiku",
				customer_id: victim.id,
			},
		];
		const { ctx, customers } = buildContext(links);
		const changedToUnverified = sessionFor({
			id: "auth_wanjiku",
			email: "mallory@attacker.example",
			name: "Wanjiku",
			emailVerified: false,
		});

		await call(changedToUnverified, ctx, "getCustomer");

		expect(customers.get(victim.id)?.email).toBe(victim.email);
	});

	it("a linked subject whose session email is verified updates the customer's email", async () => {
		const links: LinkRow[] = [
			{
				id: "link_1",
				auth_provider: "better-auth",
				auth_subject_id: "auth_wanjiku",
				customer_id: victim.id,
			},
		];
		const { ctx, customers } = buildContext(links);
		const changedToVerified = sessionFor({
			id: "auth_wanjiku",
			email: "wanjiku@new.example",
			name: "Wanjiku",
			emailVerified: true,
		});

		const resolved = await call(changedToVerified, ctx, "getCustomer");

		expect(resolved.customerId).toBe(victim.id);
		expect(customers.get(victim.id)?.email).toBe("wanjiku@new.example");
	});
});

describe("better-auth subject-updated webhook changes the email only when the body marks it verified", () => {
	const deliver = async (body: Record<string, unknown>) => {
		const links: LinkRow[] = [
			{
				id: "link_1",
				auth_provider: "better-auth",
				auth_subject_id: "auth_wanjiku",
				customer_id: victim.id,
			},
		];
		const { ctx, customers } = buildContext(links);
		const queued: unknown[] = [];
		const webhookCtx = {
			...ctx,
			jobs: {
				enqueue: async (_name: string, payload: unknown) => {
					queued.push(payload);
				},
			},
		} as unknown as SenlyPluginContext;
		const plugin = betterAuth({
			auth: sessionFor({
				id: "auth_wanjiku",
				email: victim.email,
				name: "Wanjiku",
				emailVerified: true,
			}),
			webhookSecret: "shh",
		});
		const endpoint = plugin.endpoints(webhookCtx).subjectUpdated as unknown as (
			input: Record<string, unknown>,
		) => Promise<unknown>;
		await endpoint({
			body: { auth_subject_id: "auth_wanjiku", name: "Wanjiku", ...body },
			headers: new Headers(),
			context: { options: { version: "2026-08-27" } },
		});
		const { syncSubject } = plugin.jobs(webhookCtx);
		for (const payload of queued) {
			// SAFETY: the endpoint enqueues the `syncSubject` payload it parsed.
			await syncSubject.handler(
				payload as Parameters<typeof syncSubject.handler>[0],
				webhookCtx,
			);
		}
		return customers.get(victim.id)?.email;
	};

	it("a body with email_verified true changes the customer's email", async () => {
		const email = await deliver({
			email: "wanjiku@new.example",
			email_verified: true,
		});

		expect(email).toBe("wanjiku@new.example");
	});

	it("a body with email_verified false leaves the customer's email unchanged", async () => {
		const email = await deliver({
			email: "mallory@attacker.example",
			email_verified: false,
		});

		expect(email).toBe(victim.email);
	});

	it("a body without email_verified leaves the customer's email unchanged", async () => {
		const email = await deliver({ email: "mallory@attacker.example" });

		expect(email).toBe(victim.email);
	});
});
