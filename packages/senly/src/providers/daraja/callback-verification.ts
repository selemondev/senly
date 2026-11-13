import { ApiError } from "@senly/errors";

import { realClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import type {
	ProviderCallbackContext,
	ProviderCallbackVerification,
} from "@/core/payments/provider-registry";

import {
	checkStkCallbackToken,
	extractStkCheckoutRequestId,
	getCallbackTokenSecret,
	isStkCallbackBody,
	verifyCallbackToken,
} from "./callback-token";
import { mayOwnUnrecordedStkPrompt } from "./process";
import { isAllowedDarajaCallbackIp } from "./utils";

export const verifyDarajaCallbackSource = async (
	context: ProviderCallbackContext,
	request: { body: unknown; url: string | null; sourceIp: string | null },
): Promise<ProviderCallbackVerification> => {
	const { body, url, sourceIp } = request;
	if (!sourceIp) {
		throw new ApiError(
			"Could not determine the callback source IP. Set trustedIpHeaders in createSenly to the header the proxy or tunnel writes the client IP to, or set trustSocketAddress when the server is reached without a proxy and passes its connection to billing.handler. See https://senly.app/docs/mpesa-callbacks#proxy-only-access",
			"DARAJA_CALLBACK_SOURCE_IP_MISSING",
			403,
		);
	}

	if (!isAllowedDarajaCallbackIp(sourceIp)) {
		throw new ApiError(
			`Forbidden callback source IP: ${sourceIp}`,
			"DARAJA_CALLBACK_SOURCE_IP_FORBIDDEN",
			403,
		);
	}

	const callbackTokenSecret = getCallbackTokenSecret();
	if (!callbackTokenSecret || !isStkCallbackBody(body)) {
		return {};
	}

	const callbackToken = url ? new URL(url).searchParams.get("t") : null;
	const checkoutRequestId = extractStkCheckoutRequestId(body);
	const boundIntent = checkoutRequestId
		? await context.internalAdapter.findPaymentIntentByProviderTransactionId(
				checkoutRequestId,
			)
		: null;
	const tokenIntentId = verifyCallbackToken(
		callbackToken,
		callbackTokenSecret,
		realClock.now(),
	);
	const attestedIntent =
		!boundIntent && tokenIntentId && checkoutRequestId
			? await context.internalAdapter.findPaymentIntentById(
					stripPrefix(tokenIntentId),
				)
			: null;
	const expectedIntent =
		boundIntent ??
		(attestedIntent &&
		checkoutRequestId &&
		mayOwnUnrecordedStkPrompt(attestedIntent, checkoutRequestId)
			? attestedIntent
			: null);
	if (
		checkStkCallbackToken(
			body,
			callbackToken,
			callbackTokenSecret,
			expectedIntent?.id ?? null,
			realClock.now(),
		)
	) {
		throw new ApiError(
			"Invalid or missing callback token",
			"DARAJA_CALLBACK_TOKEN_INVALID",
			403,
		);
	}
	return boundIntent ? {} : { attestedIntentId: expectedIntent?.id };
};
