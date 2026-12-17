import type {
	TronBroadcastResult,
	TronContractParameter,
	TronLinkProvider,
	TronLinkWeb,
	TronTransaction,
	TronTriggerResult,
} from "@senly/billing-core/wallets/tron";

const TRONLINK_RDNS = "org.tronlink.www";

type PayerBody =
	| { num: number }
	| TronTransaction
	| {
			contract: string;
			selector: string;
			feeLimit: number;
			parameters: readonly TronContractParameter[];
			issuer: string;
	  };

async function payer<T>(route: string, body: PayerBody | null): Promise<T> {
	const response = await fetch(
		`/e2e/tron/${route}`,
		body === null
			? undefined
			: {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				},
	);
	if (!response.ok) throw new Error(await response.text());
	// SAFETY: the wallet e2e server answers each Tron route with TronGrid's JSON for it.
	return (await response.json()) as T;
}

/** Announces a TronLink over TIP-6963 whose account and signing key stay on the wallet e2e server. */
export function announceServerTronLink(log: { walletRequests: string[] }) {
	const tronWeb: TronLinkWeb = {
		trx: {
			getBlockByNumber: (num) => payer("block", { num }),
			sign: (transaction) => payer<TronTransaction>("sign", transaction),
			sendRawTransaction: (transaction) =>
				payer<TronBroadcastResult>("broadcast", transaction),
		},
		transactionBuilder: {
			triggerSmartContract: (contract, selector, options, parameters, issuer) =>
				payer<TronTriggerResult>("trigger", {
					contract,
					selector,
					feeLimit: options.feeLimit,
					parameters,
					issuer,
				}),
		},
	};
	const provider: TronLinkProvider = {
		isTronLink: true,
		tronWeb,
		async request(request) {
			log.walletRequests.push(request.method);
			if (request.method !== "eth_requestAccounts")
				throw Object.assign(new Error("Unsupported method"), { code: 4200 });
			const { address } = await payer<{ address: string }>("account", null);
			return [address];
		},
		on: () => {},
		removeListener: () => {},
	};
	const announce = () =>
		window.dispatchEvent(
			new CustomEvent("TIP6963:announceProvider", {
				detail: Object.freeze({
					info: {
						uuid: TRONLINK_RDNS,
						name: "TronLink",
						icon: "",
						rdns: TRONLINK_RDNS,
					},
					provider,
				}),
			}),
		);
	window.addEventListener("TIP6963:requestProvider", announce);
	announce();
}
