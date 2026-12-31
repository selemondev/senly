import type { RawError } from "@senly/errors";

import {
	defineProviderLog,
	type PaymentMoney,
	type ProviderHealth,
} from "../index";
import { type Connection, read } from "./client";
import { apiErrors } from "./errors";
import { type Channel, corridor, methods } from "./methods";
import { type Account, account } from "./records";

function enabled(
	record: Account,
	channel: Channel,
	currency: PaymentMoney["currency"],
) {
	const method = record.enabled_payment_methods?.[corridor(channel, currency)];
	return method?.enabled === true && method.currencies?.[currency] !== false;
}

export async function connectAccount(connection: Connection) {
	const { key, mode, channel } = connection;
	let current: Account | undefined;

	async function health(
		signal: AbortSignal,
		network?: string,
	): Promise<ProviderHealth> {
		const log = defineProviderLog({
			action: "bachs.account.health",
			provider: { provider: key },
			details: { mode, network },
		});
		const result = await read(connection, log, signal, "/accounts/me", account);
		let error: RawError;
		if (result.type === "denied") error = apiErrors.BACHS_ACCESS_DENIED;
		else if (result.type !== "accepted") {
			const unavailable = apiErrors.BACHS_ACCOUNT_UNAVAILABLE;
			log.warn(unavailable.message, {
				outcome: "degraded",
				error: unavailable,
			});
			return {
				status: "inconclusive",
				holdSettlement: true,
				code: unavailable.code,
			};
		} else if (
			result.data.id !== connection.account ||
			!connection.owns(result.data)
		)
			error = apiErrors.BACHS_ACCOUNT_MISMATCH;
		else {
			current = result.data.is_active ? result.data : undefined;
			if (
				current &&
				channel.some(
					(method) =>
						(network === undefined || method === network) &&
						methods[method].currencies.some((unit) =>
							enabled(result.data, method, unit),
						),
				)
			)
				return { status: "passed", holdSettlement: false };
			error = apiErrors.BACHS_CHARGES_DISABLED;
		}
		if (error !== apiErrors.BACHS_CHARGES_DISABLED) current = undefined;
		log.error(error.message, { outcome: "failed", error });
		return { status: "failed", holdSettlement: true, code: error.code };
	}

	const initial = await health(AbortSignal.timeout(15_000));
	if (
		initial.status !== "passed" &&
		initial.code !== apiErrors.BACHS_CHARGES_DISABLED.code
	)
		throw new Error(initial.code);

	return {
		health,
		async available(
			channels: readonly Channel[],
			currency: PaymentMoney["currency"],
			signal: AbortSignal,
		) {
			const select = () =>
				channels.filter(
					(method) => current && enabled(current, method, currency),
				);
			const active = select();
			if (active.length) return active;
			const refreshed = await health(signal);
			return refreshed.status === "inconclusive" ? undefined : select();
		},
	};
}

export type Merchant = Awaited<ReturnType<typeof connectAccount>>;
