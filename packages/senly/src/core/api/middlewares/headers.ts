import { createPaymentMiddleware } from "./middleware";
export const headersMiddleware = createPaymentMiddleware(async (ctx) => ({
	setResponseHeaders: (rateLimit?: {
		limit: number;
		remaining: number;
		reset: number;
	}) => {
		ctx.setHeader("X-Request-Id", ctx.context.requestId);
		ctx.setHeader("X-Api-Version", ctx.context.apiVersion);

		if (rateLimit) {
			ctx.setHeader("X-RateLimit-Limit", rateLimit.limit.toString());
			ctx.setHeader("X-RateLimit-Remaining", rateLimit.remaining.toString());
			ctx.setHeader("X-RateLimit-Reset", rateLimit.reset.toString());
		}
	},
}));
