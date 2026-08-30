/**
 * Refactor notes:
 * - Kept the middleware minimal while preserving version validation behavior.
 */

import { SenlyError } from "@senly/errors";
import { API_VERSIONS, isValidVersion } from "@/core/utils/version";
import { createPaymentMiddleware } from "./middleware";

export const versionMiddleware = createPaymentMiddleware(async (ctx) => {
	const version = ctx.context.options.version!;
	if (!isValidVersion(version)) {
		throw new SenlyError(
			`Invalid API version: ${version}. Available versions: ${Object.keys(API_VERSIONS).join(", ")}`,
		);
	}

	ctx.setHeader("X-Senly-Version", version);
	return { version };
});
