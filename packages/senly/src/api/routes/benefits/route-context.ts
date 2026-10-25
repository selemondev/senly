import { getDurationMs } from "@/core/api/utils/request-timing";
import type { PaymentContext } from "@/core/types/context";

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

export const auditContext = (ctx: BenefitRouteContext, apiVersion: string) => ({
	api_version: apiVersion,
	ip_address:
		ctx.request?.headers.get("x-forwarded-for") ??
		ctx.request?.headers.get("x-real-ip") ??
		undefined,
	user_agent: ctx.request?.headers.get("user-agent") ?? undefined,
	...(ctx.context.requestId
		? { metadata: { request_id: ctx.context.requestId } }
		: {}),
});
