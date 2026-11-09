import { describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { SenlyPluginContext } from "@/core/plugins";
import { betterAuth } from "@/core/plugins/better-auth";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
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
		return { status: response.status, customerId: body.customer?.id ?? null };
	} catch {
		return { status: null, customerId: null };
	}
};

describe("better-auth links a subject to a customer only through a verified email", () => {
	it("a sign-up with an unverified email equal to an existing customer's email is not linked to that customer", async () => {
		const links: LinkRow[] = [];
		const { ctx } = buildContext(links);
		const attacker = sessionFor({
			id: "auth_attacker",
			email: victim.email,
			name: "Mallory",
			emailVerified: false,
		});

		const resolved = await call(attacker, ctx, "requireCustomer");

		expect(resolved.customerId).not.toBe(victim.id);
		expect(links.filter((link) => link.customer_id === victim.id)).toEqual([]);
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
});
