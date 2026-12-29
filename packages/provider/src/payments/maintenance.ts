import type { CallbackSource } from "../callbacks/dispatch";
import type { SendInput, StartResult } from "../contract";
import { isText } from "../validation";
import type { PaymentRefusal, PreparedCharge, Registration } from "./binding";
import { matches, readPayer, refuse, refused } from "./binding";
import { readStart, sendOnce } from "./operations";

export interface ProviderHealth {
	readonly status: "passed" | "failed" | "inconclusive";
	readonly code?: string;
	readonly holdSettlement: boolean;
}

type Destination = { type: "accepted"; address: string; matchesPayer: boolean };

type BalanceStart = StartResult<{ reference?: string }>;

type RequestBalance<Result extends BalanceStart> = (
	input: { reference: string },
	signal: AbortSignal,
) => Promise<Result>;

export type MaintenancePorts<BalanceRoute extends string = string> = {
	health?(
		input: { network?: string },
		signal: AbortSignal,
	): Promise<ProviderHealth>;
	checkDestination?(
		input: { destination: string; payer: SendInput["payer"] },
		signal: AbortSignal,
	): Promise<Destination | { type: "refused"; providerCode: string }>;
} & (
	| { readonly balanceCallback?: never; balance?: RequestBalance<BalanceStart> }
	| {
			/** Reports on this event route must match the evidence returned by the balance request. */
			readonly balanceCallback: BalanceRoute;
			balance: RequestBalance<
				StartResult<{ reference?: string; evidence: string }>
			>;
	  }
);

export interface Maintenance {
	health(
		input: CallbackSource & { network?: string },
		signal: AbortSignal,
	): Promise<ProviderHealth>;
	balance(
		input: CallbackSource & { reference: string },
		signal: AbortSignal,
	): Promise<Exclude<BalanceStart, { type: "refused" }> | PaymentRefusal>;
	checkDestination(
		input: { payment: PreparedCharge; destination: string },
		signal: AbortSignal,
	): Promise<Destination | PaymentRefusal>;
}

const unavailable: ProviderHealth = Object.freeze({
	status: "inconclusive",
	holdSettlement: true,
});

export function createMaintenance(
	entries: ReadonlyMap<string, Registration>,
	ensureOpen: () => void,
): Maintenance {
	function resolve(input: CallbackSource) {
		ensureOpen();
		const entry = entries.get(input.registration);
		if (
			!entry ||
			entry.source.registration !== input.registration ||
			entry.source.providerId !== input.providerId ||
			entry.source.account !== input.account ||
			entry.source.merchant !== input.merchant ||
			entry.source.mode !== input.mode ||
			entry.source.testClock !== input.testClock
		)
			throw new Error(
				"Provider source mismatch. Check the account and merchant.",
			);
		return entry;
	}

	async function health(
		input: CallbackSource & { network?: string },
		signal: AbortSignal,
	): Promise<ProviderHealth> {
		const { maintenance } = resolve(input).provider;
		signal.throwIfAborted();
		const { network } = input;
		if (network !== undefined && !isText(network))
			throw new TypeError("Expected a network identifier.");
		if (!maintenance?.health) return unavailable;
		try {
			const { status, holdSettlement, code } = await maintenance.health(
				{ network },
				signal,
			);
			signal.throwIfAborted();
			if (
				!["passed", "failed", "inconclusive"].includes(status) ||
				(holdSettlement !== true && holdSettlement !== false)
			)
				return unavailable;
			if (
				status !== "passed" &&
				isText(code) &&
				/^[A-Z][A-Z0-9_]{0,95}$/.test(code)
			)
				return { status, holdSettlement, code };
			return { status, holdSettlement };
		} catch {
			signal.throwIfAborted();
			return unavailable;
		}
	}

	async function balance(
		input: CallbackSource & { reference: string },
		signal: AbortSignal,
	) {
		const entry = resolve(input);
		const { reference } = input;
		if (!isText(reference))
			throw new TypeError("Expected a balance request reference.");
		const port = entry.provider.maintenance;
		const send = port?.balance;
		if (!entry.active || !send) return refuse("BALANCE_UNAVAILABLE");
		const result = await sendOnce<BalanceStart>(signal, async () => {
			const reply = await send.call(port, { reference }, signal);
			const checked = readStart(reply);
			if (checked.type !== "started" || reply.type !== "started")
				return checked;
			if (port.balanceCallback && !checked.evidence)
				return { type: "outcome_unknown" };
			if (reply.reference === undefined) return checked;
			if (!isText(reply.reference)) return { type: "outcome_unknown" };
			return { ...checked, reference: reply.reference };
		});
		return result.type === "refused"
			? refused(entry, "balance", result.providerCode)
			: result;
	}

	async function checkDestination(
		{ payment, destination }: { payment: PreparedCharge; destination: string },
		signal: AbortSignal,
	): Promise<Destination | PaymentRefusal> {
		const entry = resolve(payment.binding);
		if (!matches(entry, payment, "collect"))
			throw new Error("Payment binding mismatch. Check the original payment.");
		signal.throwIfAborted();
		if (!isText(destination))
			throw new TypeError("Expected a refund destination.");
		const { maintenance } = entry.provider;
		if (!maintenance?.checkDestination)
			return refuse("DESTINATION_CHECK_UNAVAILABLE");
		const payer = readPayer(payment.payer);
		try {
			const result = await maintenance.checkDestination(
				{ destination, payer },
				signal,
			);
			signal.throwIfAborted();
			if (result.type === "refused" && isText(result.providerCode))
				return refused(entry, "refund", result.providerCode);
			if (result.type === "accepted") {
				const { address, matchesPayer } = result;
				if (
					isText(address) &&
					(matchesPayer === true || matchesPayer === false)
				)
					return { type: "accepted", address, matchesPayer };
			}
		} catch {
			signal.throwIfAborted();
		}
		return refuse("DESTINATION_CHECK_FAILED");
	}

	return Object.freeze({ health, balance, checkDestination });
}
