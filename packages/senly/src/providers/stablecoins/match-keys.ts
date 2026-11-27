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
	`amt:${input.assetId}:${input.recipient}:${input.amount.toString()}`;

export const referenceMatchKey = (input: ReferenceMatchKeyInput): string =>
	`ref:${input.assetId}:${input.recipient}:${input.reference}`;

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
}): readonly string[] => {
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
