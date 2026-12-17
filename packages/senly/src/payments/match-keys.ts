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

export const isAmountMatchKey = (key: string): boolean =>
	key.startsWith("amt:");

export const referenceMatchKey = (input: ReferenceMatchKeyInput): string =>
	`ref:${input.recipient}:${input.assetId}:${input.reference}`;

export interface AuthorizationMatchKeyInput {
	assetId: string;
	payer: string;
	nonce: string;
}

export const authorizationMatchKey = (
	input: AuthorizationMatchKeyInput,
): string =>
	`ref:auth:${input.assetId}:${input.payer.toLowerCase()}:${input.nonce.toLowerCase()}`;

export const isAuthorizationMatchKey = (key: string): boolean =>
	key.startsWith("ref:auth:");
