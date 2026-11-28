import {
	type WalletAppIdentity,
	type WalletConnectPairInput,
	type WalletConnectProposal,
	type WalletConnectSession,
	type WalletConnectSessionEvent,
	type WalletConnectRequestParam,
	type WalletConnectTransport,
	WalletConnectorError,
	type WalletDeepLink,
} from "../wallet";
import { untilAborted } from "./abort";
import { walletFailure } from "./failure";

export type WalletConnectLinkFormat = {
	walletId: string;
	name: string;
	format: string;
	source: string;
	checked: string;
};

export const WALLETCONNECT_LINK_FORMATS: readonly WalletConnectLinkFormat[] = [
	{
		walletId: "com.trustwallet.app",
		name: "Trust Wallet",
		format: "https://link.trustwallet.com/wc?uri={uri}",
		source:
			"https://github.com/trustwallet/tw-agent-skills/blob/main/skills/sdk/references/trust-developer.md",
		checked: "2026-11-27",
	},
];

export type WalletConnectMetadata = {
	name: string;
	description: string;
	url: string;
	icons: string[];
};

export type WalletConnectProviderNamespace = {
	chains: string[];
	methods: string[];
	events: string[];
};

export type WalletConnectProviderSession = {
	namespaces: Readonly<
		Record<string, { accounts: readonly string[]; methods: readonly string[] }>
	>;
	peer: {
		metadata: {
			redirect?: { native?: string; universal?: string };
		};
	};
};

export type WalletConnectProviderEvent = {
	id: number;
	topic: string;
	params: {
		event: { name: string; data: string | number | readonly string[] };
		chainId: string;
	};
};

export type WalletConnectProviderRequest = {
	method: string;
	params: WalletConnectRequestParam | readonly WalletConnectRequestParam[];
};

export type WalletConnectProviderAnswer = string | WalletConnectRequestParam;

export type WalletConnectProviderConnect = {
	optionalNamespaces: Record<string, WalletConnectProviderNamespace>;
};

export interface WalletConnectProvider {
	session?: WalletConnectProviderSession;
	connect(
		input: WalletConnectProviderConnect,
	): Promise<WalletConnectProviderSession | undefined>;
	request(
		request: WalletConnectProviderRequest,
		chain: string,
	): Promise<WalletConnectProviderAnswer>;
	disconnect(): Promise<void>;
	abortPairingAttempt(): void;
	on(event: "display_uri", listener: (uri: string) => void): void;
	on(
		event: "session_event",
		listener: (payload: WalletConnectProviderEvent) => void,
	): void;
	on(event: "session_delete", listener: () => void): void;
	removeListener(event: "display_uri", listener: (uri: string) => void): void;
	removeListener(
		event: "session_event",
		listener: (payload: WalletConnectProviderEvent) => void,
	): void;
	removeListener(event: "session_delete", listener: () => void): void;
}

export type WalletConnectProviderInit = {
	projectId: string;
	metadata: WalletConnectMetadata;
};

export type WalletConnectTransportInput = {
	app?: WalletAppIdentity;
	init: (input: WalletConnectProviderInit) => Promise<WalletConnectProvider>;
};

const WALLETCONNECT_WALLET_ID = "walletconnect";
const REJECTION_CODES = new Set([4001, 5000]);

function pairingLinks(uri: string): readonly WalletDeepLink[] {
	return WALLETCONNECT_LINK_FORMATS.map((row) => ({
		walletId: row.walletId,
		name: row.name,
		href: row.format.replace("{uri}", encodeURIComponent(uri)),
	}));
}

function proposedChains(namespaces: WalletConnectProposal): readonly string[] {
	return Object.values(namespaces).flatMap((namespace) => namespace.chains);
}

function sessionAccounts(
	session: WalletConnectProviderSession | undefined,
): readonly string[] {
	return Object.values(session?.namespaces ?? {}).flatMap(
		(namespace) => namespace.accounts,
	);
}

function accountOn(accounts: readonly string[], chain: string): string | null {
	const account = accounts.find((entry) => entry.startsWith(`${chain}:`));
	return account === undefined ? null : account.slice(chain.length + 1);
}

function approvedAccount(
	session: WalletConnectProviderSession | undefined,
	proposal: WalletConnectProposal,
	chain: string,
): string | null {
	if (session === undefined) return null;
	const granted = Object.entries(proposal).every(([key, namespace]) =>
		namespace.methods.every((method) =>
			session.namespaces[key]?.methods.includes(method),
		),
	);
	return granted ? accountOn(sessionAccounts(session), chain) : null;
}

function isRejection(error: Error): boolean {
	return (
		("code" in error && REJECTION_CODES.has(Number(error.code))) ||
		/reject/i.test(error.message)
	);
}

function pageMetadata(
	app: WalletAppIdentity | undefined,
): WalletConnectMetadata {
	const location = globalThis.location;
	return {
		name: app?.name ?? globalThis.document?.title ?? location?.host ?? "",
		description: app?.description ?? "",
		url: location?.origin ?? "",
		icons: app?.icon ? [app.icon] : [],
	};
}

function answerValue(
	answer: WalletConnectProviderAnswer,
	field: string | undefined,
): string {
	if (!(answer instanceof Object)) return answer;
	const value = field === undefined ? undefined : answer[field];
	if (value === undefined)
		throw new WalletConnectorError(
			"outcome_unknown",
			"The wallet answered without a transaction id.",
		);
	return value;
}

function connectedSession(
	provider: WalletConnectProvider,
	input: WalletConnectPairInput,
	chain: string,
	account: string,
): WalletConnectSession {
	const redirect = provider.session?.peer.metadata.redirect;
	return {
		walletId: WALLETCONNECT_WALLET_ID,
		account,
		chainId: input.network.chainId,
		appLink: redirect?.universal || redirect?.native || null,
		accounts: () => sessionAccounts(provider.session),
		request: (request, signal) =>
			untilAborted(
				provider
					.request(
						{ method: request.method, params: request.params },
						request.chain,
					)
					.then((answer) => answerValue(answer, request.resultField))
					.catch((cause) => {
						throw walletFailure(cause);
					}),
				signal,
			),
		watch: (onEvent: (event: WalletConnectSessionEvent) => void) => {
			const onSessionEvent = (payload: WalletConnectProviderEvent) =>
				onEvent({
					type: "event",
					name: payload.params.event.name,
					chain: payload.params.chainId,
					values: [payload.params.event.data].flat().map(String),
				});
			const onDelete = () => onEvent({ type: "ended" });
			provider.on("session_event", onSessionEvent);
			provider.on("session_delete", onDelete);
			return () => {
				provider.removeListener("session_event", onSessionEvent);
				provider.removeListener("session_delete", onDelete);
			};
		},
		disconnect: () => provider.disconnect(),
	};
}

export function createWalletConnectTransport(
	input: WalletConnectTransportInput,
): WalletConnectTransport {
	let provider: Promise<WalletConnectProvider> | null = null;

	const load = (projectId: string) => {
		provider ??= input
			.init({ projectId, metadata: pageMetadata(input.app) })
			.catch((error) => {
				provider = null;
				throw error;
			});
		return provider;
	};

	return {
		connect: async (pair, onPairing, signal) => {
			signal.throwIfAborted();
			const loaded = await untilAborted(load(pair.projectId), signal);
			const chain = proposedChains(pair.namespaces)[0];
			if (chain === undefined)
				throw new WalletConnectorError("network_not_supported");
			const restored = approvedAccount(loaded.session, pair.namespaces, chain);
			if (restored !== null)
				return connectedSession(loaded, pair, chain, restored);

			const onUri = (uri: string) =>
				onPairing({ uri, links: pairingLinks(uri) });
			const onAbort = () => loaded.abortPairingAttempt();
			loaded.on("display_uri", onUri);
			signal.addEventListener("abort", onAbort, { once: true });
			try {
				const pairing = loaded.connect({
					optionalNamespaces: Object.fromEntries(
						Object.entries(pair.namespaces).map(([key, namespace]) => [
							key,
							{
								chains: [...namespace.chains],
								methods: [...namespace.methods],
								events: [...namespace.events],
							},
						]),
					),
				});
				pairing.then(
					(late) => {
						if (signal.aborted && late !== undefined)
							loaded.disconnect().catch(() => undefined);
					},
					() => undefined,
				);
				const session = await untilAborted(pairing, signal);
				const account = approvedAccount(session, pair.namespaces, chain);
				if (account === null) {
					await loaded.disconnect().catch(() => undefined);
					throw new WalletConnectorError("network_not_supported");
				}
				return connectedSession(loaded, pair, chain, account);
			} catch (error) {
				if (signal.aborted || error instanceof WalletConnectorError)
					throw error;
				const failure = walletFailure(error);
				throw new WalletConnectorError(
					isRejection(failure) ? "user_rejected" : "wallet_unavailable",
					failure.message,
				);
			} finally {
				loaded.removeListener("display_uri", onUri);
				signal.removeEventListener("abort", onAbort);
			}
		},
	};
}
