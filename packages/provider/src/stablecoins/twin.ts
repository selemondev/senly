import { createHash, randomBytes } from "node:crypto";

import {
	type ConfiguredStablecoinNetwork,
	createChainAdapter,
} from "./adapter";
import type {
	ChainFamily,
	ObservedTransfer,
	PaymentInstructions,
	PaymentProviderAdapter,
	TestTransferPort,
} from "./contract";
import type { StablecoinRegistryNetwork } from "./networks/registry";

export interface StablecoinTwinTransfer {
	readonly network: string;
	readonly assetId: string;
	readonly txId: string;
	readonly eventIndex: number;
	readonly from: string;
	readonly to: string;
	readonly amount: bigint;
	readonly references?: readonly string[];
	readonly blockRef: bigint;
	readonly blockTime: Date;
	readonly status: "final" | "pending" | "reverted";
}

export interface StablecoinTwinInput {
	readonly id: string;
	readonly family: string;
	readonly networks: readonly StablecoinRegistryNetwork[];
	readonly simulatedAccount: (seed: Uint8Array) => string;
	readonly canonicalAddress: (network: string, value: string) => string | null;
	readonly addressBody: ChainFamily["addressBody"];
	readonly destinationProblem: ChainFamily["destinationProblem"];
	readonly canonicalTransaction: (
		network: string,
		value: string,
	) => string | null;
	readonly simulatedTransaction: (entropy: Uint8Array) => string;
	readonly describePayment?: ChainFamily["describePayment"];
	readonly seed?: string;
	readonly initialHeight?: bigint;
	readonly transfers?: readonly StablecoinTwinTransfer[];
}
const deterministicBlockId = (network: string, height: bigint): string =>
	`0x${createHash("sha256").update(`${network}:${height.toString()}`).digest("hex")}`;

export const createStablecoinTwin = (
	input: StablecoinTwinInput,
): PaymentProviderAdapter => {
	const seedPrefix = input.seed ?? "senly-stablecoin-twin";
	const initialHeight = input.initialHeight ?? 1n;
	const transfers = input.transfers ?? [];
	const scripted: StablecoinTwinTransfer[] = [];
	const rows = (): readonly StablecoinTwinTransfer[] =>
		scripted.length === 0 ? transfers : [...transfers, ...scripted];
	const configured: ConfiguredStablecoinNetwork[] = input.networks.map(
		(network) => {
			const seedBytes = new TextEncoder().encode(`${seedPrefix}:${network.id}`);
			return {
				network,
				receivingAccount: input.simulatedAccount(seedBytes),
				assets: network.assets,
				sources: 1,
			};
		},
	);

	const toObserved = (row: StablecoinTwinTransfer): ObservedTransfer => ({
		network: row.network,
		assetId: row.assetId,
		txId: row.txId,
		eventIndex: row.eventIndex,
		from: row.from,
		to: row.to,
		amount: row.amount,
		references: row.references ?? [],
		blockRef: row.blockRef,
		blockId: deterministicBlockId(row.network, row.blockRef),
		blockTime: row.blockTime,
	});

	const finalHeightOf = (networkId: string): bigint => {
		let highest = initialHeight;
		for (const row of rows()) {
			if (
				row.network === networkId &&
				row.status === "final" &&
				row.blockRef > highest
			) {
				highest = row.blockRef;
			}
		}
		return highest;
	};

	const family: ChainFamily = {
		family: input.family,
		networks: () =>
			configured.map((item) => ({
				id: item.network.id,
				sources: item.sources,
			})),
		canonicalAddress: input.canonicalAddress,
		addressBody: input.addressBody,
		destinationProblem: input.destinationProblem,
		canonicalTransaction: input.canonicalTransaction,
		simulatedAccount: input.simulatedAccount,
		describePayment:
			input.describePayment ??
			((payment): PaymentInstructions => ({
				type: "send_transfer",
				network: payment.network,
				assetId: payment.asset,
				recipient: payment.recipient,
				amount: payment.amount,
				paymentUri: null,
				reference: payment.reference ?? null,
			})),
		finalHead: async ({ network }) => {
			const height = finalHeightOf(network);
			const latestTransfer = rows()
				.filter((row) => row.network === network && row.status === "final")
				.sort((left, right) => Number(right.blockRef - left.blockRef))[0];
			return {
				position: height.toString(),
				height,
				blockId: deterministicBlockId(network, height),
				blockTime: latestTransfer?.blockTime ?? new Date(0),
			};
		},
		scan: async ({ network, asset, recipient, after, upTo }) => {
			const afterHeight = BigInt(after);
			const upToHeight = BigInt(upTo);
			if (upToHeight <= afterHeight) {
				return {
					transfers: [],
					upToBlockId: null,
					next: after,
					nextHeight: afterHeight,
					nextTime: null,
				};
			}
			const matched = rows()
				.filter(
					(row) =>
						row.network === network &&
						row.assetId === asset &&
						row.to === recipient &&
						row.status === "final" &&
						row.blockRef > afterHeight &&
						row.blockRef <= upToHeight,
				)
				.map(toObserved);
			return {
				transfers: matched,
				upToBlockId: deterministicBlockId(network, upToHeight),
				next: upToHeight.toString(),
				nextHeight: upToHeight,
				nextTime: matched.at(-1)?.blockTime ?? new Date(0),
			};
		},
		scanUnfinal: async ({ network, asset, recipient, after }) => {
			const afterHeight = BigInt(after);
			const pending = rows()
				.filter(
					(row) =>
						row.network === network &&
						row.assetId === asset &&
						row.to === recipient &&
						row.status === "pending" &&
						row.blockRef > afterHeight,
				)
				.map(toObserved);
			const target = pending.reduce(
				(highest, item) => (item.blockRef > highest ? item.blockRef : highest),
				afterHeight,
			);
			return { transfers: pending, target };
		},
		lookup: async ({ network, txId }) => {
			const matched = rows().filter(
				(row) => row.network === network && row.txId === txId,
			);
			if (matched.length === 0) return { status: "not_found" };
			if (matched.some((row) => row.status === "reverted")) {
				return { status: "reverted" };
			}
			const observed = matched.map(toObserved);
			if (matched.every((row) => row.status === "final")) {
				return { status: "final", transfers: observed };
			}
			return { status: "pending", transfers: observed };
		},
		check: async () => [{ id: "twin", status: "pass", code: null }],
	};

	const testTransfers: TestTransferPort = {
		outbound: (transfer) => {
			const target = configured.find(
				(item) => item.network.id === transfer.network,
			);
			if (target === undefined) return { ok: false, problem: "network" };
			if (!target.assets.some((asset) => asset.id === transfer.assetId)) {
				return { ok: false, problem: "asset" };
			}
			const to = input.canonicalAddress(transfer.network, transfer.destination);
			if (to === null) return { ok: false, problem: "destination" };
			const txId =
				transfer.transaction === undefined
					? input.simulatedTransaction(randomBytes(32))
					: input.canonicalTransaction(transfer.network, transfer.transaction);
			if (txId === null) return { ok: false, problem: "transaction" };
			let highest = initialHeight;
			for (const row of rows()) {
				if (row.network === transfer.network && row.blockRef > highest) {
					highest = row.blockRef;
				}
			}
			const replaced = scripted.findIndex(
				(row) => row.network === transfer.network && row.txId === txId,
			);
			if (replaced !== -1) scripted.splice(replaced, 1);
			scripted.push({
				network: transfer.network,
				assetId: transfer.assetId,
				txId,
				eventIndex: 0,
				from: target.receivingAccount,
				to,
				amount: transfer.amount,
				blockRef: highest + 1n,
				blockTime: transfer.occurredAt,
				status: transfer.status,
			});
			return { ok: true, transaction: txId, from: target.receivingAccount };
		},
	};

	return {
		...createChainAdapter({ id: input.id, family, networks: configured }),
		testTransfers,
	};
};

export interface TwinOptions<
	Network extends StablecoinRegistryNetwork = StablecoinRegistryNetwork,
> {
	readonly networks?: readonly Network[];
	readonly seed?: string;
	readonly initialHeight?: bigint;
	readonly transfers?: readonly StablecoinTwinTransfer[];
}

export function defineStablecoinTwin<Network extends StablecoinRegistryNetwork>(
	definition: Omit<StablecoinTwinInput, keyof TwinOptions> & {
		networks: readonly Network[];
	},
) {
	return ({
		networks,
		seed,
		initialHeight,
		transfers,
	}: TwinOptions<Network> = {}) =>
		createStablecoinTwin({
			...definition,
			networks: networks ?? definition.networks,
			seed,
			initialHeight,
			transfers,
		});
}
