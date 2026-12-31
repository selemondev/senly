import type { ChainFamily } from "./contract";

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

export function pinnedAccount(
	pins: Readonly<Record<string, string>> | undefined,
	providerId: string,
	networkId: string,
): string | undefined {
	if (!pins) return;
	const key = providerNetworkPinKey(providerId, networkId);
	if (Object.hasOwn(pins, key)) return pins[key];
	if (Object.hasOwn(pins, networkId)) return pins[networkId];
}

export function defineChainIdentity(identity: {
	canonicalAddress: (value: string) => string | null;
	canonicalTransaction: (value: string) => string | null;
	addressBody: (canonical: string) => string;
	destinationProblem: (
		value: string,
	) => ReturnType<ChainFamily["destinationProblem"]>;
	simulatedAccount: ChainFamily["simulatedAccount"];
}) {
	return {
		canonicalAddress: (_network: string, value: string) =>
			identity.canonicalAddress(value),
		canonicalTransaction: (_network: string, value: string) =>
			identity.canonicalTransaction(value),
		addressBody: (_network: string, canonical: string) =>
			identity.addressBody(canonical),
		destinationProblem: (_network: string, value: string) =>
			identity.destinationProblem(value),
		simulatedAccount: identity.simulatedAccount,
	};
}
