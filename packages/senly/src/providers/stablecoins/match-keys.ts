import {
	type AmountMatchKeyInput,
	amountMatchKey,
	type AuthorizationMatchKeyInput,
	authorizationMatchKey,
	type ReferenceMatchKeyInput,
	referenceMatchKey,
} from "@/core/payments/match-keys";

export {
	type AmountMatchKeyInput,
	amountMatchKey,
	type AuthorizationMatchKeyInput,
	authorizationMatchKey,
	type ReferenceMatchKeyInput,
	referenceMatchKey,
};

export const matchKeysForAttempt = (input: {
	assetId: string;
	recipient: string;
	amount: bigint;
	reference: string | null;
}): readonly string[] => {
	const keys: string[] = [];
	if (input.reference !== null && input.reference !== "") {
		keys.push(
			referenceMatchKey({
				assetId: input.assetId,
				recipient: input.recipient,
				reference: input.reference,
			}),
		);
	}
	keys.push(
		amountMatchKey({
			assetId: input.assetId,
			recipient: input.recipient,
			amount: input.amount,
		}),
	);
	return keys;
};

export const matchKeysForTransfer = (input: {
	assetId: string;
	recipient: string;
	amount: bigint;
	references: readonly string[];
	payer?: string | null;
	authorizationNonce?: string;
}): readonly string[] => {
	if (input.authorizationNonce !== undefined && input.payer != null) {
		return [
			authorizationMatchKey({
				assetId: input.assetId,
				payer: input.payer,
				nonce: input.authorizationNonce,
			}),
		];
	}
	const keys = new Set<string>();
	for (const reference of input.references) {
		const trimmed = reference.trim();
		if (trimmed !== "") {
			keys.add(
				referenceMatchKey({
					assetId: input.assetId,
					recipient: input.recipient,
					reference: trimmed,
				}),
			);
		}
	}
	keys.add(
		amountMatchKey({
			assetId: input.assetId,
			recipient: input.recipient,
			amount: input.amount,
		}),
	);
	return [...keys];
};
