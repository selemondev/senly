export interface AmountMatchKeyInput {
	assetId: string;
	recipient: string;
	amount: bigint;
}

export interface ReferenceMatchKeyInput {
	assetId: string;
	recipient: string;
	reference: string;
}

export const amountMatchKey = (input: AmountMatchKeyInput): string =>
	`amt:${input.recipient}:${input.assetId}:${input.amount.toString()}`;

export const referenceMatchKey = (input: ReferenceMatchKeyInput): string =>
	`ref:${input.recipient}:${input.assetId}:${input.reference}`;
