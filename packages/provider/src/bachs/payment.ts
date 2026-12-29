import type { PaymentMoney } from "../contract";
import { matchesAmount, readMoney } from "../payments/decimal";
import { type Connection, type Log, read } from "./client";
import { nonzero, original, type Payment, type Session } from "./records";

export function matchesCharge(
	connection: Connection,
	record: Payment | NonNullable<Session["charge"]>,
	money: PaymentMoney,
	metadata: Session["metadata"],
) {
	const channels = record.meta?.senly_channels;
	return (
		connection.owns(record) &&
		record.currency === money.currency &&
		matchesAmount(money, record.amount) &&
		(!record.meta?.senly || record.meta.senly === metadata.senly) &&
		(!channels || channels.join(",") === metadata.senly_channels.join(","))
	);
}

export function paidInFull(record: Payment, total: PaymentMoney) {
	return (
		!!record.amount_paid &&
		matchesAmount(total, record.amount_paid) &&
		!nonzero(record.amount_remaining)
	);
}

export async function readCharge(
	connection: Connection,
	log: Log,
	signal: AbortSignal,
	id: string,
	reference: string,
) {
	const charge = await read(
		connection,
		log,
		signal,
		"/payments/charges/" + id,
		original,
	);
	if (charge.type !== "accepted") return charge;
	const source = charge.data;
	const money = readMoney(source.amount, source.currency);
	const { senly, senly_channels } = source.metadata;
	if (
		!money ||
		money.amount <= 0 ||
		!connection.owns(source) ||
		source.charge_id !== id ||
		senly !== connection.tag(reference, money, senly_channels)
	)
		return { type: "mismatch" } as const;
	return { type: "accepted", money, source } as const;
}
