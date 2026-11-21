import { ApiError, SenlyError } from "@senly/errors";
import type { PublicLogger } from "@senly/logger";

import type { SenlyOptions } from "@/core/types/init";

import { DARAJA_CALLBACK_IPS, isAllowedDarajaCallbackIp } from "./utils";

export const MAX_EXTRA_CALLBACK_SOURCE_IPS = 50;

const isCanonicalIpv4 = (value: string): boolean => {
	const octets = value.split(".");
	return (
		octets.length === 4 &&
		octets.every(
			(octet) =>
				/^\d{1,3}$/.test(octet) &&
				String(Number(octet)) === octet &&
				Number(octet) <= 255,
		)
	);
};

export const resolveDarajaCallbackSourceIps = (
	daraja: SenlyOptions["daraja"],
): readonly string[] => {
	const addresses = daraja?.callbackSourceIps ?? [];
	if (addresses.length > MAX_EXTRA_CALLBACK_SOURCE_IPS) {
		throw new SenlyError(
			`daraja.callbackSourceIps lists ${addresses.length} addresses. List at most ${MAX_EXTRA_CALLBACK_SOURCE_IPS}.`,
		);
	}
	for (const address of addresses) {
		if (!isCanonicalIpv4(address)) {
			throw new SenlyError(
				`daraja.callbackSourceIps holds "${address}", which is not an IPv4 address. Write each address as four numbers from 0 to 255 separated by dots, such as 196.201.214.210.`,
			);
		}
	}
	return addresses;
};

export const assertAllowedDarajaCallbackSource = (
	context: {
		options: Pick<SenlyOptions, "daraja">;
		logger: PublicLogger;
		requestId?: string | null | undefined;
	},
	clientIp: string,
): void => {
	if (
		isAllowedDarajaCallbackIp(
			clientIp,
			context.options.daraja?.callbackSourceIps,
		)
	) {
		return;
	}
	context.logger.logWarning(
		`Refused a Daraja callback from ${clientIp}: it is none of the ${DARAJA_CALLBACK_IPS.size} built-in Safaricom addresses and not in daraja.callbackSourceIps.`,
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
