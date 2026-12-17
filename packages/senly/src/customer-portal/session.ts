import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type {
	CustomerPortalSessionCreateRequest,
	CustomerPortalSessionListRequest,
	CustomerPortalSessionResponse,
	CustomerPortalSessionRevokeAllResponse,
	CustomerResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import {
	buildCheckoutSessionPath,
	normalizeCheckoutBasePath,
	normalizeCheckoutBaseUrl,
} from "@/core/utils/checkout-links";
import type { Metadata } from "@/core/utils/metadata";
import { getTrustedRequestIp } from "@/core/utils/request-ip";

import {
	signCustomerPortalToken,
	verifyCustomerPortalToken,
} from "./session-token";

export type PortalRouteContext = {
	context: PaymentContext & {
		requestId?: string;
		internalQueues?: InternalQueues;
	};
	request?: Request;
};

export type PortalSession = {
	sessionId: string;
	expiresAt: number;
	customer: CustomerResponse;
};

const DEFAULT_PORTAL_PATH = "/portal";

export const buildCustomerPortalUrl = (
	baseURL: string,
	token: string,
	portal?: { base_url: string; path?: string },
): string => {
	const base = portal
		? normalizeCheckoutBaseUrl(portal.base_url)
		: new URL(normalizeCheckoutBaseUrl(baseURL)).origin;
	return `${base}${buildCheckoutSessionPath(
		normalizeCheckoutBasePath(portal?.path ?? DEFAULT_PORTAL_PATH),
		token,
	)}`;
};

export const auditPortalAction = (
	ctx: PortalRouteContext,
	portal: { sessionId: string; customerId: string },
	log: {
		action: AuditAction;
		object_type: string;
		object_id: string;
		changes?: Parameters<
			PaymentContext["internalAdapter"]["createAuditLog"]
		>[0]["changes"];
		portal_action: string;
	},
) => {
	const headers = ctx.request?.headers;
	return ctx.context.internalAdapter.createAuditLog({
		action: log.action,
		actor_type: AuditActor.CUSTOMER,
		actor_id: portal.customerId,
		object_type: log.object_type,
		object_id: log.object_id,
		changes: log.changes,
		ip_address: headers
			? (getTrustedRequestIp(headers, ctx.context.options) ?? undefined)
			: undefined,
		user_agent: headers?.get("user-agent") ?? undefined,
		api_version: ctx.context.version,
		metadata: {
			request_id: ctx.context.requestId ?? null,
			customer_portal_session_id: portal.sessionId,
			customer_portal_action: log.portal_action,
		} satisfies Metadata,
	});
};

const customerNotFound = (customerId: string) =>
	new ApiError(
		`No customer found with id: '${customerId}'`,
		"CUSTOMER_NOT_FOUND",
		404,
	);

export const createPortalSession = async (
	ctx: PortalRouteContext,
	input: CustomerPortalSessionCreateRequest,
) => {
	const customer = await ctx.context.internalAdapter.findCustomerById(
		input.customer_id,
	);
	if (!customer || customer.deleted_at !== null) {
		throw customerNotFound(input.customer_id);
	}

	const expiresAt = new Date(
		realClock.now().getTime() + input.expires_in * 1000,
	);
	const session = await runWithTransaction(ctx.context.adapter, async () => {
		const created = await ctx.context.internalAdapter.createPortalSession(
			"billing",
			{
				customer_id: customer.id,
				expires_at: expiresAt,
			},
		);
		await auditPortalAction(
			ctx,
			{ sessionId: created.id, customerId: customer.id },
			{
				action: AuditAction.CREATE,
				object_type: "customer_portal_session",
				object_id: created.id,
				changes: { after: created },
				portal_action: "session.create",
			},
		);
		return created;
	});

	const token = signCustomerPortalToken(
		{
			sessionId: session.id,
			customerId: customer.id,
			expiresAt: session.expires_at,
		},
		ctx.context.secret,
	);
	return {
		...session,
		token,
		url: buildCustomerPortalUrl(ctx.context.baseURL, token, input.portal),
	};
};

const sessionNotFound = (sessionId: string) =>
	new ApiError(
		`No customer portal session found with id: '${sessionId}'`,
		"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
		404,
	);

export const retrievePortalSession = async (
	ctx: PortalRouteContext,
	sessionId: string,
): Promise<CustomerPortalSessionResponse> => {
	const session = await ctx.context.internalAdapter.findPortalSessionById(
		"billing",
		sessionId,
	);
	if (!session) throw sessionNotFound(sessionId);
	return session;
};

export const revokePortalSession = async (
	ctx: PortalRouteContext,
	sessionId: string,
): Promise<CustomerPortalSessionResponse> =>
	runWithTransaction(ctx.context.adapter, async () => {
		const outcome = await ctx.context.internalAdapter.revokePortalSession(
			"billing",
			sessionId,
		);
		if (!outcome) throw sessionNotFound(sessionId);
		const { session, revoked } = outcome;
		if (revoked) {
			await auditPortalAction(
				ctx,
				{ sessionId: session.id, customerId: session.customer_id },
				{
					action: AuditAction.UPDATE,
					object_type: "customer_portal_session",
					object_id: session.id,
					changes: {
						before: { revoked_at: null },
						after: { revoked_at: session.revoked_at },
					},
					portal_action: "session.revoke",
				},
			);
		}
		return session;
	});

export const listPortalSessions = async (
	ctx: PortalRouteContext,
	query: CustomerPortalSessionListRequest,
) => {
	const customer = await ctx.context.internalAdapter.findCustomerById(
		query.customer_id,
	);
	if (!customer) throw customerNotFound(query.customer_id);
	return ctx.context.internalAdapter.listPortalSessions(
		"billing",
		customer.id,
		query,
	);
};

export const revokeAllPortalSessions = async (
	ctx: PortalRouteContext,
	customerId: string,
): Promise<CustomerPortalSessionRevokeAllResponse> => {
	const customer =
		await ctx.context.internalAdapter.findCustomerById(customerId);
	if (!customer) throw customerNotFound(customerId);
	const revoked = await runWithTransaction(ctx.context.adapter, async () => {
		const sessions = await ctx.context.internalAdapter.revokeLivePortalSessions(
			"billing",
			customer.id,
		);
		for (const session of sessions) {
			await auditPortalAction(
				ctx,
				{ sessionId: session.id, customerId: session.customer_id },
				{
					action: AuditAction.UPDATE,
					object_type: "customer_portal_session",
					object_id: session.id,
					changes: {
						before: { revoked_at: null },
						after: { revoked_at: session.revoked_at },
					},
					portal_action: "session.revoke_all",
				},
			);
		}
		return sessions.length;
	});
	return {
		object: "customer_portal_session_revocation",
		customer_id: customer.id,
		revoked,
	};
};

const invalidLink = () =>
	new ApiError(
		"This customer portal link is invalid.",
		"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
		404,
	);

const expiredLink = (expiresAt: number) =>
	new ApiError(
		"This customer portal link has expired.",
		"CUSTOMER_PORTAL_SESSION_EXPIRED",
		401,
		{ expires_at: expiresAt },
	);

export const requirePortalSession = async (
	ctx: PortalRouteContext,
	token: string,
): Promise<PortalSession> => {
	const claims = verifyCustomerPortalToken(token, ctx.context.secret);
	if (!claims) throw invalidLink();
	if (claims.expiresAt * 1000 <= realClock.now().getTime()) {
		throw expiredLink(claims.expiresAt);
	}

	const session = await ctx.context.internalAdapter.findPortalSessionById(
		"billing",
		claims.sessionId,
	);
	if (
		!session ||
		session.customer_id !== claims.customerId ||
		session.expires_at !== claims.expiresAt
	) {
		throw invalidLink();
	}
	if (session.revoked_at !== null) throw expiredLink(session.expires_at);

	const customer = await ctx.context.internalAdapter.findCustomerById(
		session.customer_id,
	);
	if (!customer || customer.deleted_at !== null) throw invalidLink();

	return { sessionId: session.id, expiresAt: session.expires_at, customer };
};
