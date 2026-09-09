import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";

import * as z from "zod";

import { runWithTransaction } from "@/core/context";
import { createSenlyEndpoint } from "@/core/init";
import type { SenlyPluginContext } from "@/core/plugins";
import { defineSenlyJob, defineSenlyPlugin } from "@/core/plugins";

import { betterAuthErrors } from "./errors";
import { betterAuthEvents } from "./events";
import {
	createLink,
	deleteLinksBySubject,
	findLinkBySubject,
	findLinksByCustomer,
} from "./links";
import { betterAuthTables } from "./schema";
import type {
	BetterAuthPluginOptions,
	BetterAuthSession,
	BetterAuthUser,
} from "./types";

export { betterAuthErrors } from "./errors";
export { betterAuthEvents } from "./events";
export { betterAuthTables, customerAuthLinksSchema } from "./schema";
export type {
	BetterAuthLike,
	BetterAuthPluginOptions,
	BetterAuthSession,
	BetterAuthUser,
	CustomerAuthLink,
} from "./types";

const DEFAULT_PROVIDER = "better-auth";

/**
 * Split an auth user into Senly's required first/last name fields. Falls
 * back to the email local part when the auth provider has no name.
 */
export const deriveCustomerNames = (
	user: Pick<BetterAuthUser, "email"> & { name?: string | null },
): { first_name: string; last_name?: string } => {
	const parts = (user.name ?? "").trim().split(/\s+/).filter(Boolean);
	const [first, ...rest] = parts;

	if (!first) {
		const localPart = user.email.split("@")[0];
		return { first_name: localPart || "Customer" };
	}

	return rest.length > 0
		? { first_name: first, last_name: rest.join(" ") }
		: { first_name: first };
};

const constantTimeEqual = (left: string, right: string): boolean => {
	const leftBuffer = Buffer.from(left);
	const rightBuffer = Buffer.from(right);
	return (
		leftBuffer.length === rightBuffer.length &&
		timingSafeEqual(leftBuffer, rightBuffer)
	);
};

/**
 * HTTP-only guard for the inbound webhook receiver. Rejects everything when
 * no secret is configured — auth-side deletion cleanup is opt-in.
 */
const verifyWebhookSignature =
	(secret: string | undefined) => async (context: unknown) => {
		const headers = (context as { headers?: Headers }).headers;
		const signature = headers?.get?.("x-senly-auth-signature");

		if (!secret || !signature || !constantTimeEqual(signature, secret)) {
			throw betterAuthErrors.webhookUnauthorized();
		}
	};

const serializeSession = (session: BetterAuthSession) => ({
	subject: {
		id: session.user.id,
		email: session.user.email,
		name: session.user.name ?? null,
	},
	session: {
		id: session.session.id,
		expires_at: session.session.expiresAt ?? null,
	},
});

/**
 * `better-auth` bridge plugin.
 *
 * Bridges an existing Better Auth instance to Senly: reads the auth session
 * from request headers, links the auth subject to a Senly customer through
 * the plugin-owned `customer_auth_links` table (auto-creating the customer
 * by default), and emits webhook-visible events when links are created or
 * removed. Auth flows (sign in/up, providers, MFA) stay in Better Auth.
 */
export const betterAuth = (options: BetterAuthPluginOptions) => {
	const provider = options.provider ?? DEFAULT_PROVIDER;
	const autoCreateCustomer = options.autoCreateCustomer !== false;
	const syncProfile = options.syncProfile !== false;

	const requireSession = async (
		headers: Headers,
	): Promise<BetterAuthSession> => {
		const session = await options.auth.api.getSession({ headers });
		if (!session) throw betterAuthErrors.noSession();
		return session;
	};

	/**
	 * Drift remediation: Better Auth is the source of truth for identity, so
	 * whenever the auth profile and the linked customer disagree on
	 * email/name, the customer is corrected immediately and
	 * `better_auth.customer_synced` is emitted. Historical billing records
	 * (issued invoices, event payloads) are unaffected — they keep their own
	 * copies by design.
	 */
	const syncCustomerProfile = async (
		ctx: SenlyPluginContext,
		customer: { id: string; email: string; first_name: string },
		user: Pick<BetterAuthUser, "id" | "email"> & { name?: string | null },
	) => {
		if (!syncProfile) return customer;

		const names = deriveCustomerNames(user);
		const changedFields: string[] = [];
		if (customer.email !== user.email) changedFields.push("email");
		if (customer.first_name !== names.first_name) {
			changedFields.push("first_name");
		}

		if (changedFields.length === 0) return customer;

		ctx.logger.warn("Identity drift detected; syncing customer from auth", {
			customerId: customer.id,
			changedFields,
		});

		const updated = await ctx.internalAdapter.updateCustomer(customer.id, {
			email: user.email,
			first_name: names.first_name,
			...(names.last_name ? { last_name: names.last_name } : {}),
		});

		await ctx.events.emit("better_auth.customer_synced", {
			customer_id: customer.id,
			auth_provider: provider,
			auth_subject_id: user.id,
			changed_fields: changedFields,
		});

		return updated;
	};

	/**
	 * The core resolution flow: session subject → bridge link → customer,
	 * creating the customer and link on first sight when auto-create is on.
	 */
	const resolveCustomerForSubject = async (
		ctx: SenlyPluginContext,
		user: BetterAuthUser,
		{ autoCreate }: { autoCreate: boolean },
	) => {
		return runWithTransaction(ctx.adapter, async () => {
			const link = await findLinkBySubject(ctx.adapter, provider, user.id);

			if (link) {
				const customer = await ctx.internalAdapter.findCustomerById(
					link.customer_id,
				);
				if (!customer) throw betterAuthErrors.customerMissing();
				const synced = await syncCustomerProfile(ctx, customer, user);
				await ctx.lifecycle.customerResolved({
					customerId: synced.id,
					authSubjectId: user.id,
				});
				return { customer: synced, link, created: false };
			}

			if (!autoCreate) {
				throw betterAuthErrors.customerNotLinked();
			}

			const existing = await ctx.internalAdapter.findCustomerByEmail(
				user.email,
			);
			const customer =
				existing ??
				(await ctx.internalAdapter.createCustomer({
					email: user.email,
					...deriveCustomerNames(user),
				}));

			const createdLink = await createLink(ctx.adapter, {
				auth_provider: provider,
				auth_subject_id: user.id,
				customer_id: customer.id,
			});

			await ctx.events.emit("better_auth.customer_linked", {
				customer_id: customer.id,
				auth_provider: provider,
				auth_subject_id: user.id,
				auto_created: existing === null,
			});
			if (!existing) {
				await ctx.lifecycle.customerCreated({ customerId: customer.id });
			}
			await ctx.lifecycle.customerResolved({
				customerId: customer.id,
				authSubjectId: user.id,
			});

			return { customer, link: createdLink, created: true };
		});
	};

	return defineSenlyPlugin({
		id: "better-auth",
		version: "1.0.0",

		schema: {
			tables: betterAuthTables,
		},

		events: betterAuthEvents,

		endpoints: (ctx) => ({
			/**
			 * rpc — `billing.betterAuth.getSession({ headers })` and
			 * `GET /better-auth/session`.
			 */
			getSession: createSenlyEndpoint(
				"/better-auth/session",
				{
					method: "GET",
					requireHeaders: true,
					use: [ctx.rateLimit("read")],
				},
				async ({ headers }) => {
					const session = await requireSession(headers as Headers);
					return serializeSession(session);
				},
			),

			/**
			 * rpc — the linked customer for the authenticated subject, or null
			 * when no link exists. Never creates anything.
			 */
			getCustomer: createSenlyEndpoint(
				"/better-auth/customer",
				{
					method: "GET",
					requireHeaders: true,
					use: [ctx.rateLimit("read")],
				},
				async ({ headers }) => {
					return runWithTransaction(ctx.adapter, async () => {
						const session = await requireSession(headers as Headers);
						const link = await findLinkBySubject(
							ctx.adapter,
							provider,
							session.user.id,
						);

						if (!link) return { customer: null, linked: false };

						const customer = await ctx.internalAdapter.findCustomerById(
							link.customer_id,
						);

						if (!customer) return { customer: null, linked: false };

						const synced = await syncCustomerProfile(
							ctx,
							customer,
							session.user,
						);
						await ctx.lifecycle.customerResolved({
							customerId: synced.id,
							authSubjectId: session.user.id,
						});
						return { customer: synced, linked: true };
					});
				},
			),

			/**
			 * rpc — resolve the authenticated subject to a customer, creating the
			 * customer and bridge link on first sight (unless auto-create is off).
			 */
			requireCustomer: createSenlyEndpoint(
				"/better-auth/customer/resolve",
				{
					method: "POST",
					requireHeaders: true,
					use: [ctx.rateLimit({ max: 120, window: 60 })],
				},
				async ({ headers }) => {
					const session = await requireSession(headers as Headers);
					const { customer, created } = await resolveCustomerForSubject(
						ctx,
						session.user,
						{ autoCreate: autoCreateCustomer },
					);
					return { customer, created };
				},
			),

			/**
			 * server — the auth bridge consumed by other plugins via
			 * `ctx.endpoints.require("betterAuth")`. Never HTTP-routed, never in
			 * the SDK.
			 */
			resolveSubject: createSenlyEndpoint(
				"/better-auth/internal/resolve-subject",
				{
					method: "POST",
					metadata: { scope: "server" },
					body: z.object({ auth_subject_id: z.string().min(1) }),
				},
				async ({ body }) => {
					const link = await findLinkBySubject(
						ctx.adapter,
						provider,
						body.auth_subject_id,
					);
					return { link };
				},
			),

			/**
			 * http — inbound webhook from the auth side when a subject is
			 * deleted. Signature-checked by the plugin middleware; the actual
			 * cleanup runs on the plugin's own queue.
			 */
			subjectDeleted: createSenlyEndpoint(
				"/better-auth/webhooks/subject-deleted",
				{
					method: "POST",
					metadata: { scope: "http" },
					body: z.object({ auth_subject_id: z.string().min(1) }),
				},
				async ({ body }) => {
					await ctx.jobs.enqueue("cleanupSubject", {
						auth_subject_id: body.auth_subject_id,
					});
					return { received: true };
				},
			),

			/**
			 * http — inbound webhook from the auth side when a subject's profile
			 * changes (email/name). Drift is corrected urgently rather than
			 * waiting for the subject's next session resolve.
			 */
			subjectUpdated: createSenlyEndpoint(
				"/better-auth/webhooks/subject-updated",
				{
					method: "POST",
					metadata: { scope: "http" },
					body: z.object({
						auth_subject_id: z.string().min(1),
						email: z.email(),
						name: z.string().nullish(),
					}),
				},
				async ({ body }) => {
					await ctx.jobs.enqueue("syncSubject", {
						auth_subject_id: body.auth_subject_id,
						email: body.email,
						name: body.name ?? null,
					});
					return { received: true };
				},
			),
		}),

		middlewares: [
			{
				path: "/better-auth/webhooks/*",
				middleware: verifyWebhookSignature(options.webhookSecret),
			},
		],

		jobs: (ctx) => ({
			cleanupSubject: defineSenlyJob({
				handler: async (payload: { auth_subject_id: string }) => {
					const link = await findLinkBySubject(
						ctx.adapter,
						provider,
						payload.auth_subject_id,
					);

					if (!link) {
						ctx.logger.debug(
							"cleanupSubject: no link found for subject",
							payload.auth_subject_id,
						);
						return;
					}

					await deleteLinksBySubject(
						ctx.adapter,
						provider,
						payload.auth_subject_id,
					);

					await ctx.events.emit("better_auth.subject_unlinked", {
						customer_id: link.customer_id,
						auth_provider: provider,
						auth_subject_id: payload.auth_subject_id,
					});
				},
				options: { attempts: 3 },
			}),

			/**
			 * Drift remediation from the subject-updated webhook: re-syncs the
			 * linked customer's profile from the pushed auth data.
			 */
			syncSubject: defineSenlyJob({
				handler: async (payload: {
					auth_subject_id: string;
					email: string;
					name: string | null;
				}) => {
					const link = await findLinkBySubject(
						ctx.adapter,
						provider,
						payload.auth_subject_id,
					);

					if (!link) {
						ctx.logger.debug(
							"syncSubject: no link found for subject",
							payload.auth_subject_id,
						);
						return;
					}

					const customer = await ctx.internalAdapter.findCustomerById(
						link.customer_id,
					);

					if (!customer) {
						ctx.logger.warn(
							"syncSubject: link points at a missing customer",
							link.customer_id,
						);
						return;
					}

					await syncCustomerProfile(ctx, customer, {
						id: payload.auth_subject_id,
						email: payload.email,
						name: payload.name,
					});
				},
				options: { attempts: 3 },
			}),

			/**
			 * Operator-triggered audit: logs customers that have more than one
			 * link for this provider (a sign of subject churn on the auth side).
			 */
			auditLinks: defineSenlyJob({
				handler: async (payload: { customer_id: string }) => {
					const links = await findLinksByCustomer(
						ctx.adapter,
						provider,
						payload.customer_id,
					);

					if (links.length > 1) {
						ctx.logger.warn("Customer has multiple auth links", {
							customerId: payload.customer_id,
							linkCount: links.length,
						});
					}
				},
			}),
		}),

		init: (ctx) => {
			if (typeof options.auth?.api?.getSession !== "function") {
				throw new Error(
					"betterAuth plugin requires a Better Auth instance exposing api.getSession.",
				);
			}

			if (!options.webhookSecret) {
				ctx.logger.warn(
					"No webhookSecret configured; the subject-deleted webhook receiver will reject all requests.",
				);
			}
		},
	});
};
