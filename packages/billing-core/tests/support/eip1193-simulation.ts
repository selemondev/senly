import type { EIP1193Provider } from "viem";

export type SimulatedRpcParam = string | Readonly<Record<string, string>>;

export type SimulatedRpcRequest = {
	method: string;
	params?: readonly SimulatedRpcParam[];
};

export type SimulatedRpcResult = string | readonly string[] | null;

export type SimulatedRpc = (
	method: string,
	params: readonly SimulatedRpcParam[],
) => Promise<SimulatedRpcResult>;

export class SimulatedProviderError extends Error {
	readonly code: number;

	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

export type SimulatedEip1193Options = {
	account: string;
	chainId: number;
	knownChains: readonly number[];
	rpcChainId: number;
	rpc: SimulatedRpc;
};

export type SimulatedEip1193 = {
	readonly provider: EIP1193Provider;
	readonly requests: readonly SimulatedRpcRequest[];
	readonly sendRequests: number;
	readonly chainId: number;
	readonly openListeners: number;
	switchTo(chainId: number): void;
	changeAccount(account: string): void;
	clearAccounts(): void;
	disconnect(): void;
	holdSends(): void;
	releaseSends(): void;
};

type Listener = (value: string | readonly string[]) => void;

const hex = (value: number) => `0x${value.toString(16)}`;

export function simulatedEip1193(
	options: SimulatedEip1193Options,
): SimulatedEip1193 {
	const requests: SimulatedRpcRequest[] = [];
	const listeners = new Map<string, Set<Listener>>();
	let chainId = options.chainId;
	let account = options.account;
	let sendRequests = 0;
	let held: PromiseWithResolvers<void> | null = null;

	const emit = (event: string, value: string | readonly string[]) => {
		for (const listener of listeners.get(event) ?? []) listener(value);
	};

	const switchTo = (next: number) => {
		chainId = next;
		emit("chainChanged", hex(next));
	};

	const request = async (
		input: SimulatedRpcRequest,
	): Promise<SimulatedRpcResult> => {
		requests.push(input);
		const params = input.params ?? [];
		switch (input.method) {
			case "eth_requestAccounts":
			case "eth_accounts":
				return [account];
			case "eth_chainId":
				return hex(chainId);
			case "wallet_switchEthereumChain": {
				const [target] = params;
				const wanted =
					target instanceof Object ? Number(target.chainId) : Number.NaN;
				if (!options.knownChains.includes(wanted))
					throw new SimulatedProviderError(4902, "Unrecognized chain ID.");
				switchTo(wanted);
				return null;
			}
			case "eth_sendTransaction": {
				sendRequests += 1;
				if (held) await held.promise;
				if (chainId !== options.rpcChainId)
					throw new SimulatedProviderError(
						-32603,
						"The wallet is on another chain.",
					);
				return options.rpc(input.method, params);
			}
			default:
				return options.rpc(input.method, params);
		}
	};

	const on = (event: string, listener: Listener) => {
		const set = listeners.get(event) ?? new Set<Listener>();
		set.add(listener);
		listeners.set(event, set);
	};

	const removeListener = (event: string, listener: Listener) => {
		listeners.get(event)?.delete(listener);
	};

	return {
		// SAFETY: `request`, `on` and `removeListener` follow EIP-1193 for every method the EVM entry calls.
		provider: { request, on, removeListener } as EIP1193Provider,
		requests,
		get sendRequests() {
			return sendRequests;
		},
		get chainId() {
			return chainId;
		},
		get openListeners() {
			return [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
		},
		switchTo,
		clearAccounts: () => emit("accountsChanged", []),
		disconnect: () => emit("disconnect", "disconnected"),
		changeAccount: (next) => {
			account = next;
			emit("accountsChanged", [next]);
		},
		holdSends: () => {
			held = Promise.withResolvers<void>();
		},
		releaseSends: () => {
			held?.resolve();
			held = null;
		},
	};
}

export type SimulatedWalletAnnouncement = {
	uuid: string;
	name: string;
	icon: string;
	rdns: string;
};

export function announceEip1193(
	provider: EIP1193Provider,
	info: SimulatedWalletAnnouncement,
): void {
	globalThis.dispatchEvent(
		new CustomEvent("eip6963:announceProvider", {
			detail: Object.freeze({ info, provider }),
		}),
	);
}
