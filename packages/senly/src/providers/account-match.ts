const HEX_ADDRESS = /^0x[0-9a-f]+$/i;

export const accountsMatch = (stored: string, expected: string): boolean => {
	const left = stored.trim();
	const right = expected.trim();
	return HEX_ADDRESS.test(left) && HEX_ADDRESS.test(right)
		? left.toLowerCase() === right.toLowerCase()
		: left === right;
};

export const providerNetworkPinKey = (
	provider: string,
	network: string,
): string => `${provider}:${network}`;
