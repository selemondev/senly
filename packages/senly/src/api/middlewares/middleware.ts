import { ApiError } from "@senly/errors";
import { createMiddleware } from "better-call";

import type { PaymentRequestContext } from "@/core/types/context";
import { getHost, getOrigin, getProtocol } from "@/core/utils/url";
import { wildcardMatch } from "@/core/utils/wildcard";
type MiddlewareResponseSlot = {
	returned?: unknown | undefined;
	responseHeaders?: Headers | undefined;
};

export const optionsMiddleware = createMiddleware(async () => {
	// SAFETY: better-call uses this placeholder return for middleware context inference; the request handler injects PaymentRequestContext at runtime.
	return {} as PaymentRequestContext;
});

const INTERNAL_ORIGIN_BYPASS_PATHS = new Set(["/payment_intents/callback"]);

const shouldBypassOriginCheck = (path: string): boolean => {
	return (
		path.startsWith("/providers/") || INTERNAL_ORIGIN_BYPASS_PATHS.has(path)
	);
};

const getRequestOrigin = (request: Request | undefined): string | null => {
	const originHeader = request?.headers.get("origin")?.trim();
	if (originHeader) {
		return originHeader;
	}

	const refererHeader = request?.headers.get("referer")?.trim();
	return refererHeader ? getOrigin(refererHeader) : null;
};

const isTrustedOrigin = (origin: string, trustedOrigins: string[]): boolean => {
	const originHost = getHost(origin);
	const originProtocol = getProtocol(origin);

	return trustedOrigins.some((pattern) => {
		const normalizedPattern = pattern.trim();
		if (!normalizedPattern) {
			return false;
		}

		if (normalizedPattern.includes("*")) {
			if (normalizedPattern.includes("://")) {
				return wildcardMatch(normalizedPattern, false)(origin);
			}

			if (!originHost) {
				return false;
			}

			return wildcardMatch(normalizedPattern, ".")(originHost);
		}

		if (normalizedPattern.includes("://")) {
			return normalizedPattern === origin;
		}

		return Boolean(
			originProtocol === "https:" &&
			originHost &&
			normalizedPattern === originHost,
		);
	});
};

export const createPaymentMiddleware = createMiddleware.create({
	use: [
		optionsMiddleware,
		createMiddleware({ use: [optionsMiddleware] }, async (ctx) => {
			if (shouldBypassOriginCheck(ctx.path)) {
				return;
			}

			const requestOrigin = getRequestOrigin(ctx.request);
			if (!requestOrigin) {
				return;
			}

			const trustedOrigins = [
				...(ctx.context.options.baseURL
					? [getOrigin(ctx.context.options.baseURL)]
					: []),
				...(ctx.context.options.trustedOrigins ?? []),
			].filter((origin): origin is string => Boolean(origin));

			if (trustedOrigins.length === 0) {
				return;
			}

			if (!isTrustedOrigin(requestOrigin, trustedOrigins)) {
				throw new ApiError(
					`Forbidden request origin: ${requestOrigin}`,
					"REQUEST_ORIGIN_FORBIDDEN",
					403,
				);
			}
		}),
		createMiddleware(async () => {
			// SAFETY: better-call populates returned and responseHeaders on the middleware context after endpoint execution.
			return {} as MiddlewareResponseSlot;
		}),
	],
});
