import { ApiError } from "@senly/errors";
import { AuditAction, AuditActor } from "@senly/shared";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type {
	BenefitPortalSessionCreateRequest,
	BenefitPortalSessionResponse,
	CustomerResponse,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import { buildBenefitPortalUrl } from "@/core/utils/checkout-links";

import {
	signBenefitPortalToken,
	verifyBenefitPortalToken,
} from "./benefit-portal-token";

export const BENEFIT_PORTAL_EMAIL_LINK_TTL_SECONDS = 2_592_000;

export type BenefitPortalLookupContext = {
	secret: string;
	internalAdapter: Pick<
		PaymentContext["internalAdapter"],
		"findBenefitPortalSessionById" | "findCustomerById"
	>;
};

export type BenefitPortalRouteContext = {
	context: PaymentContext & { requestId?: string };
};

export type BenefitPortalAccess = {
	sessionId: string;
	expiresAt: number;
	customer: CustomerResponse;
};

export type BenefitPortalTokenCheck =
	| ({ status: "valid" } & BenefitPortalAccess)
	| { status: "invalid" }
	| { status: "expired"; expiresAt: number };

export const checkBenefitPortalToken = async (
	ctx: BenefitPortalLookupContext,
	token: string | undefined | null,
): Promise<BenefitPortalTokenCheck> => {
	const claims = verifyBenefitPortalToken(token, ctx.secret);
	if (!claims) return { status: "invalid" };
	if (claims.expiresAt * 1000 <= realClock.now().getTime()) {
		return { status: "expired", expiresAt: claims.expiresAt };
	}

	const session = await ctx.internalAdapter.findBenefitPortalSessionById(
		claims.sessionId,
	);
	if (!session || session.expires_at !== claims.expiresAt) {
		return { status: "invalid" };
	}
	if (session.revoked_at !== null) {
		return { status: "expired", expiresAt: session.expires_at };
	}

	const customer = await ctx.internalAdapter.findCustomerById(
		session.customer_id,
	);
	if (!customer || customer.deleted_at !== null) return { status: "invalid" };

	return {
		status: "valid",
		sessionId: session.id,
		expiresAt: session.expires_at,
		customer,
	};
};

export const findBenefitPortalCustomerId = async (
	ctx: BenefitPortalLookupContext,
	token: string | undefined | null,
): Promise<string | null> => {
	const check = await checkBenefitPortalToken(ctx, token);
	return check.status === "valid" ? check.customer.id : null;
};

export const requireBenefitPortalSession = async (
	ctx: BenefitPortalLookupContext,
	token: string,
): Promise<BenefitPortalAccess> => {
	const check = await checkBenefitPortalToken(ctx, token);
	if (check.status === "valid") return check;
	if (check.status === "expired") {
		throw new ApiError(
			"This benefits link has expired.",
			"BENEFIT_PORTAL_SESSION_EXPIRED",
			401,
			{ expires_at: check.expiresAt },
		);
	}
	throw new ApiError(
		"This benefits link is invalid.",
		"BENEFIT_PORTAL_NOT_FOUND",
		404,
	);
};

export const issueBenefitPortalLink = async (
	ctx: Pick<PaymentContext, "internalAdapter" | "secret" | "baseURL">,
	customerId: string,
	expiresInSeconds: number,
) => {
	const session = await ctx.internalAdapter.createBenefitPortalSession({
		customer_id: customerId,
		expires_at: new Date(realClock.now().getTime() + expiresInSeconds * 1000),
	});
	const token = signBenefitPortalToken(
		{ sessionId: session.id, expiresAt: session.expires_at },
		ctx.secret,
	);
	return { session, token, url: buildBenefitPortalUrl(ctx.baseURL, token) };
};

export const createPortalSession = async (
	ctx: BenefitPortalRouteContext,
	input: BenefitPortalSessionCreateRequest,
) => {
	const customer = await ctx.context.internalAdapter.findCustomerById(
		input.customer_id,
	);
	if (!customer || customer.deleted_at !== null) {
		throw new ApiError(
			`No customer found with id: '${input.customer_id}'`,
			"CUSTOMER_NOT_FOUND",
			404,
		);
	}

	return runWithTransaction(ctx.context.adapter, async () => {
		const { session, token, url } = await issueBenefitPortalLink(
			ctx.context,
			customer.id,
			input.expires_in,
		);
		await ctx.context.internalAdapter.createAuditLog({
			action: AuditAction.CREATE,
			actor_type: AuditActor.API,
			object_type: "benefit_portal_session",
			object_id: session.id,
			changes: { after: session },
			api_version: ctx.context.version,
			metadata: { request_id: ctx.context.requestId ?? null },
		});
		return { ...session, token, url };
	});
};

export const revokePortalSession = async (
	ctx: BenefitPortalRouteContext,
	sessionId: string,
): Promise<BenefitPortalSessionResponse> =>
	runWithTransaction(ctx.context.adapter, async () => {
		const outcome =
			await ctx.context.internalAdapter.revokeBenefitPortalSession(sessionId);
		if (!outcome) {
			throw new ApiError(
				`No benefit portal session found with id: '${sessionId}'`,
				"BENEFIT_PORTAL_SESSION_NOT_FOUND",
				404,
			);
		}
		const { session, revoked } = outcome;
		if (revoked) {
			await ctx.context.internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.API,
				object_type: "benefit_portal_session",
				object_id: session.id,
				changes: {
					before: { revoked_at: null },
					after: { revoked_at: session.revoked_at },
				},
				api_version: ctx.context.version,
				metadata: { request_id: ctx.context.requestId ?? null },
			});
		}
		return session;
	});
