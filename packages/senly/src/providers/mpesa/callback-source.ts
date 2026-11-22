import { ApiError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";

import { darajaSettings } from "./settings";
import { DARAJA_CALLBACK_IPS, isAllowedDarajaCallbackIp } from "./utils";

export const assertAllowedDarajaCallbackSource = (
	context: {
		logger: PublicLogger;
		requestId?: string | null | undefined;
	},
	clientIp: string,
): void => {
	if (isAllowedDarajaCallbackIp(clientIp, darajaSettings().callbackSourceIps)) {
		return;
	}
	context.logger.logWarning(
		`Refused a Daraja callback from ${clientIp}: it is none of the ${DARAJA_CALLBACK_IPS.size} built-in Safaricom addresses and not in DARAJA_CALLBACK_SOURCE_IPS.`,
		{
			domain: "provider",
			action: "callback.source_ip_forbidden",
			outcome: "failed",
			request: { requestId: context.requestId ?? null },
			details: { source_ip: clientIp },
		},
	);
	throw new ApiError(
		`Forbidden callback source IP: ${clientIp}`,
		"DARAJA_CALLBACK_SOURCE_IP_FORBIDDEN",
		403,
	);
};

export const assertDarajaCallbackIp = (
	context: Parameters<typeof assertAllowedDarajaCallbackSource>[0],
	clientIp: string | null,
): string => {
	if (!clientIp) {
		throw new ApiError(
			"Could not determine the callback source IP. Set trustedIpHeaders in createSenly to the header the proxy or tunnel writes the client IP to, or set trustSocketAddress when the server is reached without a proxy and passes its connection to billing.handler. See https://senly.dev/docs/mpesa-callbacks#proxy-only-access",
			"DARAJA_CALLBACK_SOURCE_IP_MISSING",
			403,
		);
	}

	assertAllowedDarajaCallbackSource(context, clientIp);

	return clientIp;
};
