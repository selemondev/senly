import { describe, expect, it } from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { SenlyPluginContext } from "@/core/plugins";
import { betterAuth } from "@/core/plugins/better-auth";
import type { BetterAuthLike } from "@/core/plugins/better-auth/types";
import { isSenlyPluginError } from "@/core/plugins/errors";
import type { DBAdapter, Where } from "@/core/types/db/adapter";
import type { Metadata } from "@/core/utils/metadata";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";

type Customer = {
	id: string;
	email: string;
	first_name: string;
	metadata?: Metadata;
};
type LinkRow = {
	id: string;
	auth_provider: string;
	auth_subject_id: string;
	customer_id: string;
};

const linkInsertSchema = z.object({
	auth_provider: z.string(),
	auth_subject_id: z.string(),
	customer_id: z.string(),
});

const email = "achieng@example.co.ke";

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

const isLinkField = (field: string): field is keyof LinkRow =>
	field === "id" ||
	field === "auth_provider" ||
	field === "auth_subject_id" ||
	field === "customer_id";

const matches = (link: LinkRow, where: Where[]) =>
	where.every(
		(clause) =>
			isLinkField(clause.field) && link[clause.field] === String(clause.value),
	);

const buildContext = (seed: Customer[] = [], seedLinks: LinkRow[] = []) => {
	const links: LinkRow[] = [...seedLinks];
	const customers = new Map<string, Customer>(
		seed.map((customer) => [customer.id, customer]),
	);
	const adapter = partialFake<DBAdapter>({
		findOne: async ({ where }) =>
			links.find((link) => matches(link, where)) ?? null,
		findMany: async ({ where = [] }) =>
			links.filter((link) => matches(link, where)),
		create: async ({ data }) => {
			const row: LinkRow = {
				id: `link_${links.length + 1}`,
				...linkInsertSchema.parse(data),
			};
			links.push(row);
			return row;
		},
	});
	adapter.transaction = async (callback) => callback(adapter);
	const passthrough = createPaymentMiddleware(async () => ({}));
	const ctx = partialFake<SenlyPluginContext>({
		adapter,
		internalAdapter: {
			findCustomersByEmail: async (value: string) =>
				[...customers.values()].filter(
					(customer) => customer.email === value.toLowerCase(),
				),
			findCustomerById: async (id: string) => customers.get(id) ?? null,
			createCustomer: async (input) => {
				const created: Customer = {
					id: `cus_${customers.size + 1}`,
					email: input.email,
					first_name: input.first_name ?? "",
				};
				customers.set(created.id, created);
				return created;
			},
			updateCustomer: async (id, patch) => {
				const existing = customers.get(id);
				if (!existing) throw new Error(`missing customer ${id}`);
				const next: Customer = { ...existing };
				if (patch.email !== undefined) next.email = patch.email;
				if (patch.first_name !== undefined && patch.first_name !== null) {
					next.first_name = patch.first_name;
				}
				if (patch.metadata !== undefined) next.metadata = patch.metadata;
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
	return { ctx, links, customers };
};

const resolve = async (auth: BetterAuthLike, ctx: SenlyPluginContext) => {
	const endpoints = betterAuth({ auth }).endpoints?.(ctx);
	if (!endpoints) throw new Error("missing Better Auth endpoints");
	// SAFETY: plugin endpoints are better-call endpoints callable with this direct input shape.
	const endpoint = endpoints.requireCustomer as DirectEndpoint;
	try {
		const response = await endpoint({
			headers: new Headers(),
			context: { options: { version: "2026-11-26" } },
			asResponse: true,
		});
		if (!(response instanceof Response)) {
			throw new Error("expected a Response from requireCustomer");
		}
		// SAFETY: the endpoint answers `{ customer }` with a nullable customer.
		const body = (await response.json()) as { customer: Customer | null };
		return {
			code: null,
			status: response.status,
			customerId: body.customer?.id ?? null,
		};
	} catch (error) {
		const cause = error instanceof Error ? error.cause : error;
		if (!isSenlyPluginError(cause)) throw error;
		return { code: cause.code, status: cause.statusCode, customerId: null };
	}
};

const verified = (id: string, name: string) =>
	sessionFor({ id, email, name, emailVerified: true });

const linkTo = (subject: string, customerId: string): LinkRow => ({
	id: `link_${subject}`,
	auth_provider: "better-auth",
	auth_subject_id: subject,
	customer_id: customerId,
});

describe("better-auth links a verified subject to a customer by email only when one unlinked customer has it", () => {
	it("links the subject to the only unlinked customer with that email", async () => {
		const guest = { id: "cus_guest", email, first_name: "Achieng" };
		const { ctx, links, customers } = buildContext([guest]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_guest");
		expect(links.map((link) => link.customer_id)).toEqual(["cus_guest"]);
		expect([...customers.keys()]).toEqual(["cus_guest"]);
	});

	it("links the subject to the only unlinked customer that the server created with that email", async () => {
		const imported = {
			id: "cus_imported",
			email,
			first_name: "Achieng",
			metadata: { created_by: "migration" },
		};
		const { ctx, links, customers } = buildContext([imported]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_imported");
		expect(links.map((link) => link.customer_id)).toEqual(["cus_imported"]);
		expect([...customers.keys()]).toEqual(["cus_imported"]);
	});

	it("creates a new customer instead of linking a guest that checkout created with that email", async () => {
		const guest = {
			id: "cus_guest",
			email,
			first_name: "Mallory",
			metadata: { created_by: "checkout" },
		};
		const { ctx, links, customers } = buildContext([guest]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).not.toBeNull();
		expect(resolved.customerId).not.toBe("cus_guest");
		expect(links.map((link) => link.customer_id)).toEqual([
			resolved.customerId,
		]);
		expect(customers.size).toBe(2);
	});

	it("links the only unlinked customer that is not a checkout guest when a guest has the same email", async () => {
		const guest = {
			id: "cus_guest",
			email,
			first_name: "Mallory",
			metadata: { created_by: "checkout" },
		};
		const open = { id: "cus_open", email, first_name: "Achieng" };
		const { ctx, links } = buildContext([guest, open]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_open");
		expect(links.map((link) => link.customer_id)).toEqual(["cus_open"]);
	});

	it("creates a new customer when the only customer with that email belongs to another subject", async () => {
		const held = { id: "cus_held", email, first_name: "Mallory" };
		const { ctx, links, customers } = buildContext(
			[held],
			[linkTo("auth_first", "cus_held")],
		);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).not.toBeNull();
		expect(resolved.customerId).not.toBe("cus_held");
		expect(links.map((link) => link.auth_subject_id)).toEqual([
			"auth_first",
			"auth_owner",
		]);
		expect(customers.size).toBe(2);
	});

	it("creates a new customer instead of choosing between several unlinked customers with that email", async () => {
		const first = { id: "cus_first", email, first_name: "First" };
		const second = { id: "cus_second", email, first_name: "Second" };
		const { ctx, links, customers } = buildContext([first, second]);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).not.toBeNull();
		expect(["cus_first", "cus_second"]).not.toContain(resolved.customerId);
		expect(links.map((link) => link.customer_id)).toEqual([
			resolved.customerId,
		]);
		expect(customers.size).toBe(3);
	});

	it("links the single unlinked customer even when other customers with that email are already linked", async () => {
		const held = { id: "cus_held", email, first_name: "Mallory" };
		const open = { id: "cus_open", email, first_name: "Achieng" };
		const { ctx, links } = buildContext(
			[held, open],
			[linkTo("auth_first", "cus_held")],
		);

		const resolved = await resolve(verified("auth_owner", "Achieng"), ctx);

		expect(resolved.customerId).toBe("cus_open");
		expect(links.map((link) => link.customer_id)).toEqual([
			"cus_held",
			"cus_open",
		]);
	});

	it("resolves a returning subject to the customer it was linked to", async () => {
		const { ctx } = buildContext();
		const first = verified("auth_first", "Achieng");

		const created = await resolve(first, ctx);
		const again = await resolve(first, ctx);

		expect(created.customerId).not.toBeNull();
		expect(again.customerId).toBe(created.customerId);
	});
});
