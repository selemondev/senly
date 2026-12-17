import {
	findWebhookSecretProblem,
	verifyWebhookFromRequest,
} from "@senly/webhooks";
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

export type DerivedCustomerNames = {
	first_name: string;
	last_name?: string;
};

export const deriveCustomerNames = (
	user: Pick<BetterAuthUser, "email"> & { name?: string | null },
): DerivedCustomerNames => {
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

const webhookMiddlewareContextSchema = z.object({
	request: z.instanceof(Request).optional(),
});

const webhookErrorSchema = z.object({
	code: z.string(),
});

const verifyWebhookSignature =
	(
		secret: string | undefined,
		logger: () => SenlyPluginContext["logger"] | undefined,
	) =>
	async (context: unknown) => {
		const parsedContext = webhookMiddlewareContextSchema.safeParse(context);
		const request = parsedContext.success
			? parsedContext.data.request
			: undefined;
		if (!secret || !request) throw betterAuthErrors.webhookUnauthorized();

		const result = await verifyWebhookFromRequest(request, { secret });
		if (!result.ok) {
			const parsedError = webhookErrorSchema.safeParse(result.error);
			logger()?.warn("Better Auth webhook rejected.", {
				code: parsedError.success ? parsedError.data.code : "UNKNOWN",
			});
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

/** Links Better Auth subjects to Senly customers; sign-in, providers and MFA stay in Better Auth. */
export const betterAuth = (options: BetterAuthPluginOptions) => {
	const provider = options.provider ?? DEFAULT_PROVIDER;
	const autoCreateCustomer = options.autoCreateCustomer !== false;
	const syncProfile = options.syncProfile !== false;

	let pluginLogger: SenlyPluginContext["logger"] | undefined;

	const requireSession = async (
		headers: Headers,
	): Promise<BetterAuthSession> => {
		const session = await options.auth.api.getSession({ headers });
		if (!session) throw betterAuthErrors.noSession();
		return session;
	};

	const syncCustomerProfile = async (
		ctx: SenlyPluginContext,
		customer: { id: string; email: string; first_name: string },
		user: Pick<BetterAuthUser, "id" | "email" | "emailVerified"> & {
			name?: string | null;
		},
	) => {
		if (!syncProfile) return customer;

		const names = deriveCustomerNames(user);
		const changedFields: string[] = [];
		const syncEmail = user.emailVerified && customer.email !== user.email;
		if (syncEmail) changedFields.push("email");
		if (customer.first_name !== names.first_name) {
			changedFields.push("first_name");
		}

		if (changedFields.length === 0) return customer;

		ctx.logger.warn("Identity drift detected; syncing customer from auth", {
			customerId: customer.id,
			changedFields,
		});

		const customerPatch: Parameters<
			SenlyPluginContext["internalAdapter"]["updateCustomer"]
		>[1] = {
			first_name: names.first_name,
		};
		if (syncEmail) customerPatch.email = user.email;
		if (names.last_name) customerPatch.last_name = names.last_name;

		const updated = await ctx.internalAdapter.updateCustomer(
			customer.id,
			customerPatch,
		);

		await ctx.events.emit("better_auth.customer_synced", {
			customer_id: customer.id,
			auth_provider: provider,
			auth_subject_id: user.id,
			changed_fields: changedFields,
		});

		return updated;
	};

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

			if (!user.emailVerified) throw betterAuthErrors.emailNotVerified();

			const sameEmail = await ctx.internalAdapter.findCustomersByEmail(
				user.email,
			);
			const unlinked: typeof sameEmail = [];
			for (const candidate of sameEmail) {
				if (candidate.metadata?.created_by === "checkout") continue;
				const links = await findLinksByCustomer(
					ctx.adapter,
					provider,
					candidate.id,
				);
				if (links.length === 0) unlinked.push(candidate);
			}
			const existing = unlinked.length === 1 ? (unlinked[0] ?? null) : null;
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
			getSession: createSenlyEndpoint(
				"/better-auth/session",
				{
					method: "GET",
					metadata: { public: true },
					requireHeaders: true,
					use: [ctx.rateLimit("read")],
				},
				async ({ headers }) => {
					// SAFETY: `requireHeaders: true` guarantees better-call supplies `headers` before invoking the handler.
					const session = await requireSession(headers as Headers);
					return serializeSession(session);
				},
			),

			getCustomer: createSenlyEndpoint(
				"/better-auth/customer",
				{
					method: "GET",
					metadata: { public: true },
					requireHeaders: true,
					use: [ctx.rateLimit("read")],
				},
				async ({ headers }) => {
					return runWithTransaction(ctx.adapter, async () => {
						// SAFETY: `requireHeaders: true` guarantees better-call supplies `headers` before invoking the handler.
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

			requireCustomer: createSenlyEndpoint(
				"/better-auth/customer/resolve",
				{
					method: "POST",
					metadata: { public: true },
					requireHeaders: true,
					use: [ctx.rateLimit({ max: 120, window: 60 })],
				},
				async ({ headers }) => {
					// SAFETY: `requireHeaders: true` guarantees better-call supplies `headers` before invoking the handler.
					const session = await requireSession(headers as Headers);
					const { customer, created } = await resolveCustomerForSubject(
						ctx,
						session.user,
						{ autoCreate: autoCreateCustomer },
					);
					return { customer, created };
				},
			),

			/** Server-only auth bridge other plugins reach via `ctx.endpoints.require("betterAuth")`. */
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

			subjectDeleted: createSenlyEndpoint(
				"/better-auth/webhooks/subject-deleted",
				{
					method: "POST",
					metadata: { scope: "http", public: true },
					cloneRequest: true,
					body: z.object({ auth_subject_id: z.string().min(1) }),
				},
				async ({ body }) => {
					await ctx.jobs.enqueue("cleanupSubject", {
						auth_subject_id: body.auth_subject_id,
					});
					return { received: true };
				},
			),

			/** Subject-updated webhook that syncs profile changes to the linked customer. */
			subjectUpdated: createSenlyEndpoint(
				"/better-auth/webhooks/subject-updated",
				{
					method: "POST",
					metadata: { scope: "http", public: true },
					cloneRequest: true,
					body: z.object({
						auth_subject_id: z.string().min(1),
						email: z.email(),
						email_verified: z.boolean().optional(),
						name: z.string().nullish(),
					}),
				},
				async ({ body }) => {
					await ctx.jobs.enqueue("syncSubject", {
						auth_subject_id: body.auth_subject_id,
						email: body.email,
						email_verified: body.email_verified === true,
						name: body.name ?? null,
					});
					return { received: true };
				},
			),
		}),

		middlewares: [
			{
				path: "/better-auth/webhooks/*",
				middleware: verifyWebhookSignature(
					options.webhookSecret,
					() => pluginLogger,
				),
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

			syncSubject: defineSenlyJob({
				handler: async (payload: {
					auth_subject_id: string;
					email: string;
					email_verified?: boolean;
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
						emailVerified: payload.email_verified === true,
						name: payload.name,
					});
				},
				options: { attempts: 3 },
			}),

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
			pluginLogger = ctx.logger;
			if (!(options.auth?.api?.getSession instanceof Function)) {
				throw new Error(
					"betterAuth plugin requires a Better Auth instance exposing api.getSession.",
				);
			}

			if (options.webhookSecret) {
				const problem = findWebhookSecretProblem(options.webhookSecret);
				if (problem) {
					throw new Error(`betterAuth webhookSecret ${problem}.`);
				}
			} else {
				ctx.logger.warn(
					"No webhookSecret configured; the subject-deleted webhook receiver will reject all requests.",
				);
			}
		},
	});
};
