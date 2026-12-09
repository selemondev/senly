import { getDurationMs } from "@/core/api/utils/request-timing";
import type { PaymentContext } from "@/core/types/context";
import { getAuditIpAddress } from "@/core/utils/request-ip";

export type BenefitRouteContext = {
	context: PaymentContext & { requestId?: string };
	request?: Request;
};

export const requestMeta = (
	ctx: BenefitRouteContext,
	route: string,
	startedAt: number,
	statusCode: number,
) => ({
	requestId: ctx.context.requestId ?? null,
	method: ctx.request?.method ?? null,
	route,
	statusCode,
	durationMs: getDurationMs(startedAt),
	userAgent: ctx.request?.headers.get("user-agent") ?? null,
	forwardedFor: ctx.request?.headers.get("x-forwarded-for") ?? null,
	realIp: ctx.request?.headers.get("x-real-ip") ?? null,
});

export type BenefitAuditContext = {
	api_version: string;
	ip_address: string | undefined;
	user_agent: string | undefined;
	metadata?: { request_id: string };
};

export const auditContext = (
	ctx: BenefitRouteContext,
	apiVersion: string,
): BenefitAuditContext => {
	const context: BenefitAuditContext = {
		api_version: apiVersion,
		ip_address: getAuditIpAddress(ctx.request, ctx.context.options),
		user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	};
	if (ctx.context.requestId) {
		context.metadata = { request_id: ctx.context.requestId };
	}
	return context;
};
