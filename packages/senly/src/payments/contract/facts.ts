export type Facts = Record<string, string | number | boolean | null>;

export interface StoredFacts {
	route: string;
	receivedAt: Date;
	facts: Facts;
}

export interface StreamPosition {
	order: bigint;
	token: string;
}

export interface TransferOrigin {
	source: number;
	sources: number;
	blockId: string;
	eventIndex?: number;
	id?: string;
}

export interface TransferFact {
	kind: "transfer";
	transaction: string;
	origin: TransferOrigin | null;
	network: string;
	assetId: string;
	receipt: string;
	from: string | null;
	to: string;
	amount: bigint;
	matchKeys: readonly string[];
	occurredAt: Date;
	trust: "seen" | "final";
	finality?: { reached: bigint; target: bigint };
	reviewReason?: string;
	facts: Facts;
}

export const transferReceiptKey = (
	fact: Pick<TransferFact, "transaction" | "origin" | "receipt" | "facts">,
): string => {
	if (fact.origin === null) return fact.receipt;
	if (fact.origin.id !== undefined && fact.origin.id !== "") {
		return `${fact.transaction}:${fact.origin.id}`;
	}
	if (fact.origin.eventIndex !== undefined) {
		return `${fact.transaction}:${fact.origin.eventIndex}`;
	}
	const eventIndex = fact.facts.event_index;
	if (
		eventIndex !== undefined &&
		eventIndex !== null &&
		eventIndex !== false &&
		eventIndex !== true &&
		eventIndex !== ""
	) {
		return `${fact.transaction}:${String(eventIndex)}`;
	}
	if (fact.receipt !== "" && fact.receipt !== fact.transaction) {
		return fact.receipt;
	}
	return `${fact.transaction}:${fact.origin.blockId}`;
};

export type ProviderFact =
	| {
			kind: "attempt_hint";
			providerReference: string;
			reference?: string;
			facts: Facts;
	  }
	| {
			kind: "external_reversal";
			network: string;
			receipt: string;
			reversalReceipt: string;
			amount: bigint;
			occurredAt: Date;
			facts: Facts;
	  }
	| { kind: "refund_hint"; providerRefundReference: string; facts: Facts }
	| { kind: "payout_hint"; providerPayoutReference: string; facts: Facts }
	| {
			kind: "account_balance";
			network: string;
			account: string;
			assetId: string;
			amount: bigint;
			asOf: Date;
	  }
	| TransferFact;

export type ProviderResult =
	| {
			status: "succeeded";
			amount: bigint;
			receipt: string;
			payer: string | null;
			raw: unknown;
	  }
	| { status: "failed"; providerCode: string; raw: unknown }
	| { status: "pending"; raw: unknown }
	| { status: "not_found"; raw: unknown };

export type StartResult<Started> =
	| Started
	| { kind: "refused"; providerCode: string }
	| { kind: "not_sent"; reason: "request_not_sent" }
	| { kind: "outcome_unknown" };
