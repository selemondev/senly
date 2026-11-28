import { SolanaMobileWalletAdapterWalletName } from "@solana-mobile/wallet-standard-mobile";
import type { Wallets } from "@wallet-standard/app";
import { afterEach, describe, expect, it } from "vitest";

import { SOLANA_WALLET_CHAINS, solanaWallets } from "../../src/wallets/solana";

type StandardWallet = Parameters<Wallets["register"]>[number];
type RegisterCallback = (api: {
	register: (wallet: StandardWallet) => () => void;
}) => void;

const ANDROID_CHROME =
	"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("solanaWallets on an Android browser", () => {
	const userAgent = navigator.userAgent;

	afterEach(() => {
		Reflect.deleteProperty(globalThis, "window");
		Reflect.deleteProperty(globalThis, "document");
		Reflect.deleteProperty(globalThis, "isSecureContext");
		Reflect.deleteProperty(globalThis, "location");
		Object.defineProperty(navigator, "userAgent", {
			value: userAgent,
			configurable: true,
		});
	});

	it("registers the Mobile Wallet Adapter wallet once, before discovery, with the pinned chains", () => {
		const registered: StandardWallet[] = [];
		const onRegister = (event: Event) => {
			if (!("detail" in event)) return;
			// SAFETY: Wallet Standard's register-wallet event carries the wallet's register callback.
			const callback = event.detail as RegisterCallback;
			callback({
				register: (wallet) => {
					registered.push(wallet);
					return () => undefined;
				},
			});
		};
		globalThis.addEventListener("wallet-standard:register-wallet", onRegister);
		Object.assign(globalThis, {
			window: Object.assign(globalThis, {
				isSecureContext: true,
				location: new URL("https://pay.example.com/c/cs_pro_monthly"),
			}),
			document: { referrer: "" },
		});
		Object.defineProperty(navigator, "userAgent", {
			value: ANDROID_CHROME,
			configurable: true,
		});

		const client = solanaWallets({ app: { name: "Senly Pay" } });
		client.connector.discover(() => undefined)();
		client.connector.discover(() => undefined)();
		solanaWallets().connector.discover(() => undefined)();
		globalThis.removeEventListener(
			"wallet-standard:register-wallet",
			onRegister,
		);

		expect(registered).toHaveLength(1);
		const [wallet] = registered;
		expect(wallet?.name).toBe(SolanaMobileWalletAdapterWalletName);
		expect(wallet?.chains).toEqual(
			SOLANA_WALLET_CHAINS.map((entry) => entry.chain),
		);
		expect(Object.keys(wallet?.features ?? {})).toContain(
			"solana:signAndSendTransaction",
		);
	});
});
