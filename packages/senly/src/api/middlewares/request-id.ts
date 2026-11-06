import { createPaymentMiddleware } from "./middleware";

export const REQUEST_ID_HEADER = "X-Request-Id";

const requestIds = new WeakMap<Request, string>();

export const newRequestId = () => `req_${crypto.randomUUID()}`;

/** The one id the server assigns to this request, created on first use. */
export const requestIdFor = (request: Request): string => {
	const existing = requestIds.get(request);
	if (existing) return existing;
	const requestId = newRequestId();
	requestIds.set(request, requestId);
	return requestId;
};

/** Returns the response carrying `X-Request-Id`, copying it only when the header is missing. */
export const withRequestIdHeader = (
	response: Response,
	requestId: string,
): Response => {
	if (response.headers.has(REQUEST_ID_HEADER)) return response;
	const tagged = new Response(response.body, response);
	tagged.headers.set(REQUEST_ID_HEADER, requestId);
	return tagged;
};

export const requestIdMiddleware = createPaymentMiddleware(async (ctx) => {
	const requestId = ctx.request ? requestIdFor(ctx.request) : newRequestId();

	ctx.setHeader(REQUEST_ID_HEADER, requestId);

	return { requestId };
});
