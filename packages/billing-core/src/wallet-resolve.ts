import * as z from "zod/mini";

import type { StablecoinNetworkOption } from "./checkout-client";
import type {
	StablecoinFamilyClient,
	WalletConnectInput,
	WalletInfo,
	WalletNetwork,
	WalletPairing,
} from "./wallet";

/** Address families that billing-core pays from a wallet; every other family pays by sending only. */
export const STABLECOIN_WALLET_FAMILIES: readonly string[] = [
	"evm",
	"solana",
	"tron",
];

export type StablecoinPaymentPath = "wallet" | "manual";

/** A server network paired with the app's client for its family, or null when it pays by sending only. */
export type ResolvedStablecoinNetwork = {
	network: StablecoinNetworkOption;
	client: StablecoinFamilyClient | null;
	paths: readonly StablecoinPaymentPath[];
};

const WALLET_AND_MANUAL: readonly StablecoinPaymentPath[] = [
	"wallet",
	"manual",
];
const MANUAL_ONLY: readonly StablecoinPaymentPath[] = ["manual"];

/** Pairs each server network with the app's family client; clients for families the server did not return are ignored. */
export function resolveStablecoinFamilies(
	networks: readonly StablecoinNetworkOption[],
	families: readonly StablecoinFamilyClient[],
): readonly ResolvedStablecoinNetwork[] {
	return networks.map((network) => {
		const client = STABLECOIN_WALLET_FAMILIES.includes(network.family)
			? (families.find((family) => family.family === network.family) ?? null)
			: null;
		return {
			network,
			client,
			paths: client === null ? MANUAL_ONLY : WALLET_AND_MANUAL,
		};
	});
}

export function walletNetwork(network: StablecoinNetworkOption): WalletNetwork {
	return { id: network.id, chainId: network.chainId, name: network.name };
}

/** The `connect` input for one wallet on one server network, with the network's WalletConnect project id. */
export function walletConnectInput(
	network: StablecoinNetworkOption,
	walletId: string,
	onPairing?: (pairing: WalletPairing) => void,
): WalletConnectInput {
	return {
		walletId,
		network: walletNetwork(network),
		walletConnectProjectId: network.walletConnectProjectId,
		onPairing,
	};
}

const inlineImage = z
	.string()
	.check(z.regex(/^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i));

/** The wallet icon when it is an inline `data:image/` URL, otherwise null. */
export function walletIcon(icon: string | null): string | null {
	return icon === null ? null : (inlineImage.safeParse(icon).data ?? null);
}

/** Ids of the installed or on-phone wallets whose name another listed wallet also uses. */
export function walletsSharingName(
	wallets: readonly WalletInfo[],
): ReadonlySet<string> {
	const byName = new Map<string, string[]>();
	for (const wallet of wallets) {
		if (wallet.via === "walletconnect") continue;
		const name = wallet.name.trim().toLowerCase();
		byName.set(name, [...(byName.get(name) ?? []), wallet.id]);
	}
	return new Set([...byName.values()].filter((ids) => ids.length > 1).flat());
}

const VIA_ORDER: Record<WalletInfo["via"], number> = {
	injected: 0,
	mobile_wallet_adapter: 1,
	walletconnect: 2,
};

/** Discovered wallets in list order: injected by name, then on-phone wallets, then WalletConnect when the network has a project id. */
export function listWallets(
	wallets: readonly WalletInfo[],
	network: StablecoinNetworkOption,
): readonly WalletInfo[] {
	const seen = new Set<string>();
	const listed: WalletInfo[] = [];
	for (const wallet of wallets) {
		if (seen.has(wallet.id)) continue;
		if (
			wallet.via === "walletconnect" &&
			network.walletConnectProjectId === null
		)
			continue;
		seen.add(wallet.id);
		listed.push({ ...wallet, icon: walletIcon(wallet.icon) });
	}
	return listed.sort(
		(a, b) =>
			VIA_ORDER[a.via] - VIA_ORDER[b.via] || a.name.localeCompare(b.name, "en"),
	);
}
