const HEX_ADDRESS = /^0x[0-9a-f]+$/i;

export const accountsMatch = (
	stored: string,
	expected: string,
	canonicalize?: (value: string) => string | null,
): boolean => {
	const left = stored.trim();
	const right = expected.trim();
	if (canonicalize !== undefined) {
		const canonicalLeft = canonicalize(left);
		const canonicalRight = canonicalize(right);
		if (canonicalLeft !== null && canonicalRight !== null) {
			return canonicalLeft === canonicalRight;
		}
		if (canonicalLeft !== null || canonicalRight !== null) {
			return false;
		}
	}
	return HEX_ADDRESS.test(left) && HEX_ADDRESS.test(right)
		? left.toLowerCase() === right.toLowerCase()
		: left === right;
};

export const providerNetworkPinKey = (
	provider: string,
	network: string,
): string => `${provider}:${network}`;

const LOOK_ALIKE_END = 4;

export const isLookAlikeAddress = (
	destinationBody: string,
	payerBody: string,
): boolean =>
	destinationBody !== payerBody &&
	destinationBody.slice(0, LOOK_ALIKE_END) ===
		payerBody.slice(0, LOOK_ALIKE_END) &&
	destinationBody.slice(-LOOK_ALIKE_END) === payerBody.slice(-LOOK_ALIKE_END);
