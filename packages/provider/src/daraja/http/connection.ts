import {
	defineProviderLog,
	type ProviderHealth,
	type ProviderMode,
} from "../../index";
import type { DarajaConfig } from "../configuration/settings";
import { API_ERROR_CODES } from "../errors/api";
import { createClient } from "./client";
import { openTransport } from "./transport";

export type Connection = ReturnType<typeof openConnection>;

export function openConnection(
	config: DarajaConfig,
	callbackUrl: URL,
	key: string,
) {
	const { settings, account, callbackSourceIps, paybill } = config;
	if (!settings.apiUrl && callbackUrl.protocol !== "https:")
		throw new TypeError("Daraja requires an HTTPS callback URL.");
	const unsentRequestErrors = new WeakSet<object>();
	function markRequestNotSent(cause: unknown) {
		if (cause instanceof Object) unsentRequestErrors.add(cause);
	}
	function sendFailure(cause: unknown) {
		return cause instanceof Object && unsentRequestErrors.has(cause)
			? ({ type: "not_sent", reason: "request_not_sent" } as const)
			: ({ type: "outcome_unknown" } as const);
	}
	const { request, checkCredentials } = openTransport(
		settings,
		markRequestNotSent,
	);
	const client = createClient({
		settings: () => settings,
		callbackURL: () => callbackUrl.href,
		publicBaseURL: () => callbackUrl.origin,
		request,
		markRequestNotSent,
		now: () => new Date(),
	});

	const mode: ProviderMode =
		settings.environment === "sandbox" ? "test" : "live";
	async function health(
		{ network }: { network?: string },
		signal: AbortSignal,
	): Promise<ProviderHealth> {
		if (network !== undefined && network !== "mpesa")
			return { status: "inconclusive", holdSettlement: true };
		const log = defineProviderLog({
			action: "daraja.account.health",
			provider: { provider: key },
			details: { mode },
		});
		const status = await checkCredentials(signal);
		if (status === "passed") {
			log.info("Daraja accepted the configured credentials.", {
				outcome: "success",
			});
			return { status, holdSettlement: false };
		}
		if (status === "failed") {
			const error = API_ERROR_CODES.DARAJA_CREDENTIALS_REJECTED;
			log.error(error.message, { outcome: "failed", error });
			return { status, holdSettlement: false, code: error.code };
		}
		log.warn("Daraja did not confirm the credentials.", {
			outcome: "degraded",
		});
		return { status, holdSettlement: false };
	}

	return {
		key,
		mode,
		secret: settings.callbackTokenSecret,
		scope: JSON.stringify([mode, account, callbackUrl.pathname]),
		client,
		account,
		settings,
		health,
		sendFailure,
		sourceIps: callbackSourceIps,
		paybill,
	};
}
