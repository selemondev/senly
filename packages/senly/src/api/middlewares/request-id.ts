import { createPaymentMiddleware } from "./middleware";
export const requestIdMiddleware = createPaymentMiddleware(async (ctx) => {
	const requestId = `req_${crypto.randomUUID()}`;

	ctx.setHeader("X-Request-Id", requestId);

	return { requestId };
});
