import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type {
	CustomerPortalSessionCreateRequest,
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
	generateCustomerPortalSessionId,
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
		actor_type: AuditActor.API,
		actor_id: portal.sessionId,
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
			customer_id: portal.customerId,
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

	const now = realClock.now();
	const createdAt = Math.floor(now.getTime() / 1000);
	const expiresAt = createdAt + input.expires_in;
	const sessionId = generateCustomerPortalSessionId();
	const token = signCustomerPortalToken(
		{ sessionId, customerId: customer.id, expiresAt },
		ctx.context.secret,
	);

	await auditPortalAction(
		ctx,
		{ sessionId, customerId: customer.id },
		{
			action: AuditAction.CREATE,
			object_type: "customer_portal_session",
			object_id: sessionId,
			changes: {
				after: {
					id: sessionId,
					customer_id: customer.id,
					expires_at: expiresAt,
				},
			},
			portal_action: "session.create",
		},
	);

	return {
		id: sessionId,
		object: "customer_portal_session" as const,
		customer_id: customer.id,
		expires_at: expiresAt,
		created_at: createdAt,
		token,
		url: buildCustomerPortalUrl(ctx.context.baseURL, token, input.portal),
	};
};

const invalidLink = () =>
	new ApiError(
		"This customer portal link is invalid.",
		"CUSTOMER_PORTAL_SESSION_NOT_FOUND",
		404,
	);

export const requirePortalSession = async (
	ctx: PortalRouteContext,
	token: string,
): Promise<PortalSession> => {
	const claims = verifyCustomerPortalToken(token, ctx.context.secret);
	if (!claims) throw invalidLink();

	if (claims.expiresAt * 1000 <= realClock.now().getTime()) {
		throw new ApiError(
			"This customer portal link has expired.",
			"CUSTOMER_PORTAL_SESSION_EXPIRED",
			401,
			{ expires_at: claims.expiresAt },
		);
	}

	const customer = await ctx.context.internalAdapter.findCustomerById(
		claims.customerId,
	);
	if (!customer || customer.deleted_at !== null) throw invalidLink();

	return {
		sessionId: claims.sessionId,
		expiresAt: claims.expiresAt,
		customer,
	};
};
