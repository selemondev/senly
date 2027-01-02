import type { WalletConnectSession, WalletWatchEvent } from "../wallet";

export type WalletConnectLink = {
	kind: "walletconnect";
	walletId: string;
	session: WalletConnectSession;
	account: string | null;
	listeners: Set<() => void>;
};

export function watchWalletConnect(
	link: WalletConnectLink,
	chain: string,
	chainIdOf: (value: string) => string,
	validAddress: (value: string) => boolean,
	emit: (event: WalletWatchEvent) => void,
) {
	const end = () => {
		link.account = null;
		emit({ type: "ended" });
	};
	return link.session.watch((event) => {
		if (event.type === "ended") return end();
		if (link.account === null) return;
		const value = event.values[0];
		if (event.name === "chainChanged" && value !== undefined)
			return emit({ type: "network", chainId: chainIdOf(value) });
		if (event.name !== "accountsChanged" || event.chain !== chain) return;
		const prefix = `${chain}:`;
		const account = value?.startsWith(prefix)
			? value.slice(prefix.length)
			: value;
		if (!account || !validAddress(account)) {
			end();
			void link.session.disconnect().catch(() => undefined);
			return;
		}
		link.account = account;
		emit({ type: "account", account });
	});
}
