import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { SenlyPluginContext } from "@/core/plugins";
import { betterAuth } from "@/core/plugins/better-auth";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
import { SenlyPluginError } from "@/core/plugins/errors";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";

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

const readLinkField = (link: LinkRow, field: string): string | undefined => {
	if (field === "id") return link.id;
	if (field === "auth_provider") return link.auth_provider;
	if (field === "auth_subject_id") return link.auth_subject_id;
	if (field === "customer_id") return link.customer_id;
	return undefined;
};

const sessionFor = (user: {
	id: string;
	email: string;
	name: string;
	emailVerified: boolean;
}): BetterAuthLike =>
	partialFake<BetterAuthLike>({
		api: {
			getSession: async () => ({
				user,
				session: { id: `session_${user.id}` },
			}),
		},
	});

const buildContext = (links: LinkRow[]) => {
	const customers = new Map<string, Customer>([[victim.id, { ...victim }]]);
	const adapter = partialFake<DBAdapter>({
		findOne: async ({ where }) => {
			const found =
				links.find((link) =>
					where.every(
						(clause) =>
							readLinkField(link, clause.field) === String(clause.value),
					),
				) ?? null;
			// SAFETY: tests query only LinkRow records through this fake adapter.
			return found as never;
		},
		create: async ({ data }) => {
			// SAFETY: tests insert only LinkRow records through this fake adapter.
			const row: LinkRow = {
				id: `link_${links.length + 1}`,
				...(data as Omit<LinkRow, "id">),
			};
			links.push(row);
			// SAFETY: tests insert only LinkRow records through this fake adapter.
			return row as never;
		},
	});
	adapter.transaction = async (callback) => callback(adapter);
	const passthrough = createPaymentMiddleware(async () => ({}));
	const ctx = partialFake<SenlyPluginContext>({
		adapter,
		internalAdapter: {
			findCustomersByEmail: async (email: string) =>
				[...customers.values()].filter(
					(customer) => customer.email === email.toLowerCase(),
				),
			findCustomerById: async (id: string) => customers.get(id) ?? null,
			createCustomer: async (input) => {
				const created: Customer = {
					id: "cus_new",
					email: input.email,
					first_name: input.first_name ?? "",
				};
				customers.set(created.id, created);
				return created;
			},
			updateCustomer: async (id: string, patch) => {
				const existing = customers.get(id);
				if (!existing) throw new Error(`missing customer ${id}`);
				const next: Customer = {
					...existing,
					email: patch.email ?? existing.email,
					first_name: patch.first_name ?? existing.first_name,
				};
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
	});
	return { ctx, customers };
};

const call = async (
	auth: BetterAuthLike,
	ctx: SenlyPluginContext,
	name: "requireCustomer" | "getCustomer",
) => {
	const endpoints = betterAuth({ auth }).endpoints?.(ctx);
	if (!endpoints) throw new Error("missing Better Auth endpoints");
	// SAFETY: better-auth plugin endpoints are callable better-call endpoints matching DirectEndpoint.
	const endpoint = endpoints[name] as DirectEndpoint;
	try {
		// SAFETY: asResponse: true makes the better-call endpoint resolve to a Response.
		const response = (await endpoint({
			headers: new Headers(),
			context: { options: { version: "2026-11-26" } },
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
	const deliver = async (body: { email: string; email_verified?: boolean }) => {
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
		const webhookCtx = partialFake<SenlyPluginContext>({
			...ctx,
			jobs: {
				enqueue: async <Payload>(_name: string, payload: Payload) => {
					queued.push(payload);
					return null;
				},
			},
		});
		const plugin = betterAuth({
			auth: sessionFor({
				id: "auth_wanjiku",
				email: victim.email,
				name: "Wanjiku",
				emailVerified: true,
			}),
			webhookSecret: "shh",
		});
		// SAFETY: subjectUpdated is a callable better-call endpoint matching DirectEndpoint.
		const endpoint = plugin.endpoints(webhookCtx)
			.subjectUpdated as DirectEndpoint;
		await endpoint({
			body: { auth_subject_id: "auth_wanjiku", name: "Wanjiku", ...body },
			headers: new Headers(),
			context: { options: { version: "2026-11-26" } },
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
