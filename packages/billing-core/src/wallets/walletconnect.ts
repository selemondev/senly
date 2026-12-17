/**
 * npm install @walletconnect/universal-provider
 * pnpm add @walletconnect/universal-provider
 * yarn add @walletconnect/universal-provider
 * bun add @walletconnect/universal-provider
 */
import { UniversalProvider } from "@walletconnect/universal-provider";

import type { WalletAppIdentity, WalletConnectTransport } from "../wallet";
import { createWalletConnectTransport } from "./walletconnect-transport";

export {
	WALLETCONNECT_LINK_FORMATS,
	type WalletConnectLinkFormat,
} from "./walletconnect-transport";

export type WalletConnectOptions = {
	/** Name, description and icon the wallet shows for this page; the URL is always the page origin. */
	app?: WalletAppIdentity;
};

/** WalletConnect v2 through `@walletconnect/universal-provider`, created on the first WalletConnect press. */
export function walletConnect(
	options: WalletConnectOptions = {},
): WalletConnectTransport {
	return createWalletConnectTransport({
		app: options.app,
		init: (input) => UniversalProvider.init(input),
	});
}
