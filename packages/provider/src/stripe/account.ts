import type { RawError } from "@senly/errors";

import { defineProviderLog, type ProviderHealth } from "../index";
import { type Connection, createRequest } from "./client";
import { apiErrors } from "./errors";
import { account } from "./records";

async function inspectAccount(
	connection: Connection,
	signal?: AbortSignal,
): Promise<ProviderHealth> {
	const { config, key, mode, sdk } = connection;
	const log = defineProviderLog({
		action: "stripe.account.health",
		provider: { provider: key },
		details: { mode },
	});
	let error: RawError;
	try {
		const { api } = createRequest(connection, "read", log, signal);
		const data = account.parse(await api.accounts.retrieveCurrent());
		const capability = data.capabilities?.card_payments;
		if (data.id !== config.accountId) error = apiErrors.STRIPE_ACCOUNT_MISMATCH;
		else if (
			!data.charges_enabled ||
			(capability !== undefined && capability !== "active")
		)
			error = apiErrors.STRIPE_CHARGES_DISABLED;
		else return { status: "passed", holdSettlement: false };
	} catch (cause) {
		signal?.throwIfAborted();
		if (
			cause instanceof sdk.errors.StripeAuthenticationError ||
			cause instanceof sdk.errors.StripePermissionError
		)
			error = apiErrors.STRIPE_CREDENTIALS_REJECTED;
		else {
			const unavailable = apiErrors.STRIPE_ACCOUNT_UNAVAILABLE;
			log.warn(unavailable.message, {
				outcome: "degraded",
				error: unavailable,
			});
			return {
				status: "inconclusive",
				holdSettlement: true,
				code: unavailable.code,
			};
		}
	}
	log.error(error.message, { outcome: "failed", error });
	return { status: "failed", holdSettlement: true, code: error.code };
}

export async function connectAccount(connection: Connection) {
	let current = await inspectAccount(connection);
	if (
		current.status !== "passed" &&
		current.code !== apiErrors.STRIPE_CHARGES_DISABLED.code
	)
		throw new Error(current.code);

	async function refresh(signal: AbortSignal) {
		current = await inspectAccount(connection, signal);
		return current;
	}
	return {
		health: refresh,
		async checkCharges(signal: AbortSignal) {
			return current.status === "passed" ? current : refresh(signal);
		},
	};
}
