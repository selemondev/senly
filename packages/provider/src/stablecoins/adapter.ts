import { ProviderUnavailableError } from "@senly/errors";

import {
	matchKeysForAttempt,
	matchKeysForTransfer,
} from "../payments/transfer-keys";
import { isLookAlikeAddress } from "./accounts";
import { validateStablecoinPrepareAmount } from "./amount";
import {
	type ChainFamily,
	type CollectPort,
	type DoctorResult,
	type LookupInput,
	type LookupResult,
	type NetworkCheck,
	type NetworkCheckInput,
	type ObservedTransfer,
	type ObservePort,
	type ObserveStream,
	type PaymentProviderAdapter,
	type ProviderAsset,
	type ProviderDescription,
	type ProviderNetwork,
	type ScanInput,
	type ScanResult,
	type StreamHead,
	type TransferFact,
	transferReceiptKey,
	type X402NetworkCheck,
} from "./contract";
import { STABLECOIN_PROVIDER_ERRORS } from "./errors";
import {
	BROWSER_TRANSPORTS,
	type StablecoinRegistryAsset,
	type StablecoinRegistryNetwork,
} from "./networks/registry";
import type { NetworkConfig } from "./networks/settings";
import { SourcePool, type SourcePoolOptions } from "./networks/source-pool";
import {
	STABLECOIN_OBSERVE_ACTIVE_EVERY_MS,
	STABLECOIN_OBSERVE_IDLE_EVERY_MS,
} from "./networks/thresholds";
import { createX402Authorization, x402NetworkOf } from "./x402/authorization";

export interface ConfiguredStablecoinNetwork {
	readonly network: StablecoinRegistryNetwork;
	readonly receivingAccount: string;
	readonly assets: readonly StablecoinRegistryAsset[];
	readonly sources: number;
	readonly refundSources?: readonly string[];
}

export interface ChainAdapterInput {
	readonly id: string;
	readonly family: ChainFamily;
	readonly networks: readonly ConfiguredStablecoinNetwork[];
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
	readonly checkTimeoutMs?: number;
}

export function defineChainAdapter<
	Input extends {
		readonly networks: readonly NetworkConfig<StablecoinRegistryNetwork>[];
		readonly sourcePoolOptions?: SourcePoolOptions;
		readonly watchOnly?: boolean;
	},
>(definition: {
	id: string;
	createFamily(input: Input): ChainFamily;
	sources(network: Input["networks"][number]): number;
	refundSources?(
		network: Input["networks"][number],
	): readonly string[] | undefined;
	checkTimeoutMs?(input: Input): number;
}) {
	return (input: Input): PaymentProviderAdapter =>
		createChainAdapter({
			id: definition.id,
			family: definition.createFamily(input),
			networks: input.networks.map((config) => ({
				network: config.network,
				receivingAccount: config.receivingAccount,
				assets: config.assets,
				sources: definition.sources(config),
				refundSources: definition.refundSources?.(config),
			})),
			sourcePoolOptions: input.sourcePoolOptions,
			watchOnly: input.watchOnly,
			checkTimeoutMs: definition.checkTimeoutMs?.(input),
		});
}

export type SourceCheckRun =
	| {
			readonly source: number;
			readonly ok: true;
			readonly results: readonly DoctorResult[];
			readonly latestTime?: Date | null;
	  }
	| {
			readonly source: number;
			readonly ok: false;
	  };

export const foldSourceChecks = (
	runs: readonly SourceCheckRun[],
): NetworkCheck => {
	const results: DoctorResult[] = [];
	let latestTime: Date | null = null;
	let hasInconclusive = runs.length === 0;
	for (const run of runs) {
		if (!run.ok) {
			hasInconclusive = true;
			results.push({
				id: `rpc_source_${run.source + 1}`,
				status: "inconclusive",
				code: "PROVIDER_UNAVAILABLE",
			});
			continue;
		}
		results.push(...run.results);
		if (
			run.latestTime !== undefined &&
			run.latestTime !== null &&
			(latestTime === null || run.latestTime.getTime() > latestTime.getTime())
		) {
			latestTime = run.latestTime;
		}
	}
	if (
		runs.length === 1 &&
		!results.some((result) => result.id === "verify_source")
	) {
		results.push({
			id: "verify_source",
			status: "warn",
			code: "STABLECOIN_VERIFY_SOURCE_UNSET",
		});
	} else if (runs.length > 1) {
		const available = runs.filter(
			(run) =>
				run.ok &&
				!run.results.some(
					(result) =>
						result.status === "fail" || result.status === "inconclusive",
				),
		).length;
		results.push({
			id: `rpc_sources_${available}_of_${runs.length}`,
			status: available === runs.length ? "pass" : "warn",
			code: available === runs.length ? null : "PROVIDER_UNAVAILABLE",
		});
	}
	const failed = results.find((result) => result.status === "fail");
	const holdSettlement = results.some(
		(result) => result.status === "fail" && result.holdSettlement === true,
	);
	if (failed !== undefined) {
		return {
			outcome: "failed",
			code: failed.code,
			results,
			latestTime,
			holdSettlement,
		};
	}
	const unanswered = results.find((result) => result.status === "inconclusive");
	if (hasInconclusive || unanswered !== undefined) {
		return {
			outcome: "inconclusive",
			code: unanswered?.code ?? "PROVIDER_UNAVAILABLE",
			results,
			latestTime,
			holdSettlement,
		};
	}
	return {
		outcome: "passed",
		code: null,
		results,
		latestTime,
		holdSettlement,
	};
};

const OBSERVE_ACTIVE_EVERY_MS = STABLECOIN_OBSERVE_ACTIVE_EVERY_MS;
const OBSERVE_IDLE_EVERY_MS = STABLECOIN_OBSERVE_IDLE_EVERY_MS;
const CHECKS_AFTER_MS = [15_000, 30_000, 60_000, 120_000, 300_000] as const;
const RECEIPT_VERIFY_SCHEDULE_MS = [
	15_000, 30_000, 60_000, 120_000, 300_000, 600_000,
] as const;

const toProviderAsset = (
	asset: StablecoinRegistryAsset,
): ProviderAsset & { reserveOffset?: boolean } => {
	const described: ProviderAsset & { reserveOffset?: boolean } = {
		id: asset.id,
		symbol: asset.symbol,
		decimals: asset.decimals,
		unit: asset.unit,
		step: asset.step,
		min: asset.min,
		max: asset.max_amount,
		highValueFrom: asset.high_value_from,
		reserveOffset: asset.reserveOffset,
	};
	if (asset.x402 !== undefined) described.x402 = true;
	return described;
};

const toProviderNetwork = (
	configured: ConfiguredStablecoinNetwork,
): ProviderNetwork => ({
	id: configured.network.id,
	slug: configured.network.slug,
	name: configured.network.name,
	family: configured.network.family,
	methodType: "stablecoin",
	testnet: configured.network.testnet,
	payer: { type: "address" },
	accounts: [configured.receivingAccount],
	refundSources: configured.refundSources ?? [],
	acceptsUnsolicited: true,
	expectedWaitSeconds: { ...configured.network.expected_wait_seconds },
	explorerName: configured.network.explorer_name,
	explorerTxTemplate: configured.network.explorer_tx_template || null,
	chainId:
		configured.network.family === "evm"
			? String(configured.network.chainId)
			: configured.network.id,
	feeAsset: configured.network.fee_asset,
	paymentUriVerified: configured.network.payment_uri_verified,
	browserTransports: BROWSER_TRANSPORTS[configured.network.family],
	flow: "PAYER_TRANSFER",
	window: { ...configured.network.window },
	assets: configured.assets.map(toProviderAsset),
});

const transferReceiptId = (transfer: ObservedTransfer): string =>
	`${transfer.txId}:${transfer.eventIndex}`;

const transferSignature = (transfer: ObservedTransfer): string =>
	[
		transfer.network,
		transfer.assetId,
		transfer.txId,
		transfer.eventIndex,
		transfer.from,
		transfer.to,
		transfer.amount.toString(),
		transfer.blockRef.toString(),
		transfer.blockId,
		[...transfer.references].sort().join(","),
		transfer.authorizationNonce ?? "",
	].join("|");

const transfersMatch = (
	left: readonly ObservedTransfer[],
	right: readonly ObservedTransfer[],
): boolean => {
	if (left.length !== right.length) return false;
	const counts = new Map<string, number>();
	for (const transfer of left) {
		const transferKey = transferSignature(transfer);
		counts.set(transferKey, (counts.get(transferKey) ?? 0) + 1);
	}
	for (const transfer of right) {
		const transferKey = transferSignature(transfer);
		const remaining = counts.get(transferKey);
		if (remaining === undefined || remaining <= 0) return false;
		if (remaining === 1) counts.delete(transferKey);
		else counts.set(transferKey, remaining - 1);
	}
	return counts.size === 0;
};

const toTransferFact = (
	transfer: ObservedTransfer,
	input: {
		source: number;
		sources: number;
		trust: "seen" | "final";
		finality?: { reached: bigint; target: bigint };
	},
): TransferFact => {
	const fact: TransferFact = {
		type: "transfer",
		transaction: transfer.txId,
		origin: {
			source: input.source,
			sources: input.sources,
			blockId: transfer.blockId,
			eventIndex: transfer.eventIndex,
		},
		network: transfer.network,
		assetId: transfer.assetId,
		receipt: transferReceiptId(transfer),
		from: transfer.from,
		to: transfer.to,
		amount: transfer.amount,
		matchKeys: matchKeysForTransfer({
			assetId: transfer.assetId,
			recipient: transfer.to,
			amount: transfer.amount,
			references: transfer.references,
			payer: transfer.from,
			authorizationNonce: transfer.authorizationNonce,
		}),
		occurredAt: transfer.blockTime,
		trust: input.trust,
		facts: {
			block_ref: transfer.blockRef.toString(),
			block_id: transfer.blockId,
			event_index: transfer.eventIndex,
		},
	};
	if (input.finality !== undefined) {
		fact.finality = input.finality;
	}
	return fact;
};

const filterRelevantTransfers = (
	configured: ConfiguredStablecoinNetwork,
	transfers: readonly ObservedTransfer[],
	purpose: LookupInput["purpose"] = "settle",
): readonly ObservedTransfer[] => {
	const assetsById = new Map(
		configured.assets.map((asset) => [asset.id, asset]),
	);
	return transfers.filter((transfer) => {
		const asset = assetsById.get(transfer.assetId);
		if (asset === undefined || transfer.network !== configured.network.id) {
			return false;
		}
		return (
			purpose === "refund" ||
			(transfer.to === configured.receivingAccount &&
				transfer.amount >= asset.step)
		);
	});
};

const droppedPendingReceipts = (
	pending: ScanInput["pending"],
	facts: readonly TransferFact[],
	unfinalScanned: boolean,
): string[] => {
	if (!unfinalScanned) return [];
	const present = new Set(facts.map(transferReceiptKey));
	return pending
		.map(({ receipt }) => receipt)
		.filter((receipt) => !present.has(receipt));
};

const runSourceChecks = (
	configured: ConfiguredStablecoinNetwork,
	signal: AbortSignal,
	run: (source: number) => Promise<readonly DoctorResult[]>,
): Promise<SourceCheckRun[]> =>
	Promise.all(
		Array.from(
			{ length: configured.sources },
			async (_, source): Promise<SourceCheckRun> => {
				if (signal.aborted) {
					return { source, ok: false };
				}
				try {
					const sourceResults = await run(source);
					if (signal.aborted) return { source, ok: false };
					let latestTime: Date | null = null;
					for (const result of sourceResults) {
						const candidate = result.latestBlockTime;
						if (
							candidate instanceof Date &&
							(latestTime === null ||
								candidate.getTime() > latestTime.getTime())
						) {
							latestTime = candidate;
						}
					}
					return { source, ok: true, results: sourceResults, latestTime };
				} catch {
					return { source, ok: false };
				}
			},
		),
	);

export const createChainAdapter = (
	input: ChainAdapterInput,
): PaymentProviderAdapter => {
	const { id, family, networks } = input;
	const byId = new Map(networks.map((item) => [item.network.id, item]));
	const pool = new SourcePool(
		networks.map((item) => ({
			id: item.network.id,
			sources: item.sources,
			budget: item.network.request_budget,
		})),
		input.sourcePoolOptions,
	);

	const description: ProviderDescription = {
		networks: networks.map(toProviderNetwork),
		refunds: "recorded",
		partialRefunds: false,
		timing: {
			checksAfterMs: CHECKS_AFTER_MS,
			checkEveryMs: OBSERVE_ACTIVE_EVERY_MS,
			hintChecksAfterMs: CHECKS_AFTER_MS,
			unknownOutcomeFailAfterMs: null,
			silentQueryAfterMs: null,
			promptExpiresAfterMs: null,
			promptWatchAfterMs: null,
			receiptChecksAfterMs: {
				PAYER_TRANSFER: RECEIPT_VERIFY_SCHEDULE_MS,
				UNSOLICITED: RECEIPT_VERIFY_SCHEDULE_MS,
			},
		},
	};
	if (input.checkTimeoutMs !== undefined) {
		description.timing.checkTimeoutMs = input.checkTimeoutMs;
	}

	const streams: readonly ObserveStream[] = networks.map((item) =>
		Object.freeze({
			id: item.network.id,
			network: item.network.id,
			activeEveryMs: OBSERVE_ACTIVE_EVERY_MS,
			idleEveryMs: OBSERVE_IDLE_EVERY_MS,
			historyMs: null,
		}),
	);

	const verifiedFinalHead = async (
		configured: ConfiguredStablecoinNetwork,
		now: Date,
		signal: AbortSignal,
	): Promise<StreamHead> => {
		const networkId = configured.network.id;
		const first = await pool.runAcrossSources(
			networkId,
			(source, requestSignal) =>
				family.finalHead({ network: networkId, source }, requestSignal),
			signal,
		);
		if (configured.sources < 2) {
			return {
				position: { order: first.value.height, token: first.value.position },
				headTime: first.value.blockTime,
				latestTime: now,
			};
		}
		const second = await pool.runAcrossSources(
			networkId,
			(source, requestSignal) =>
				family.finalHead({ network: networkId, source }, requestSignal),
			signal,
			first.source,
		);
		if (
			first.value.height === second.value.height &&
			first.value.blockId !== second.value.blockId
		) {
			throw new ProviderUnavailableError({ source: second.source });
		}
		const chosen =
			first.value.height <= second.value.height ? first.value : second.value;
		return {
			position: { order: chosen.height, token: chosen.position },
			headTime: chosen.blockTime,
			latestTime: now,
		};
	};

	const scanAssetVerified = async (
		configured: ConfiguredStablecoinNetwork,
		asset: StablecoinRegistryAsset,
		after: string,
		upTo: string,
		signal: AbortSignal,
	) => {
		const networkId = configured.network.id;
		const first = await pool.runAcrossSources(
			networkId,
			(source, requestSignal) =>
				family.scan(
					{
						network: networkId,
						asset: asset.id,
						recipient: configured.receivingAccount,
						after,
						upTo,
						source,
					},
					requestSignal,
				),
			signal,
		);
		if (configured.sources < 2) {
			return first;
		}
		const second = await pool.runAcrossSources(
			networkId,
			(source, requestSignal) =>
				family.scan(
					{
						network: networkId,
						asset: asset.id,
						recipient: configured.receivingAccount,
						after,
						upTo: first.value.next,
						source,
					},
					requestSignal,
				),
			signal,
			first.source,
		);
		if (
			first.value.nextHeight !== second.value.nextHeight ||
			first.value.upToBlockId !== second.value.upToBlockId ||
			!transfersMatch(first.value.transfers, second.value.transfers)
		) {
			throw new ProviderUnavailableError({ source: second.source });
		}
		return first;
	};

	const lookup = async (
		lookupInput: LookupInput,
		signal: AbortSignal,
	): Promise<LookupResult> => {
		const configured = byId.get(lookupInput.network);
		if (configured === undefined) return { status: "not_found" };
		const excludeSource =
			lookupInput.prior !== null && configured.sources >= 2
				? lookupInput.prior.source
				: undefined;
		const first = await pool.runAcrossSources(
			configured.network.id,
			(source, requestSignal) =>
				family.lookup(
					{
						network: configured.network.id,
						txId: lookupInput.transaction,
						source,
					},
					requestSignal,
				),
			signal,
			excludeSource,
		);
		if (first.value.status === "not_found") return { status: "not_found" };
		if (first.value.status === "reverted") {
			return { status: "failed", providerCode: "reverted" };
		}
		const relevant = filterRelevantTransfers(
			configured,
			first.value.transfers,
			lookupInput.purpose,
		);
		if (first.value.status === "pending") {
			return {
				status: "pending",
				transfers: relevant.map((transfer) => ({
					...toTransferFact(transfer, {
						source: first.source,
						sources: configured.sources,
						trust: "seen",
					}),
					trust: "seen" as const,
				})),
			};
		}
		if (configured.sources >= 2) {
			const corroboration = await pool.runAcrossSources(
				configured.network.id,
				(source, requestSignal) =>
					family.lookup(
						{
							network: configured.network.id,
							txId: lookupInput.transaction,
							source,
						},
						requestSignal,
					),
				signal,
				first.source,
			);
			if (corroboration.value.status !== "final") {
				return {
					status: "pending",
					transfers: relevant.map((transfer) => ({
						...toTransferFact(transfer, {
							source: first.source,
							sources: configured.sources,
							trust: "seen",
						}),
						trust: "seen" as const,
					})),
				};
			}
			const secondRelevant = filterRelevantTransfers(
				configured,
				corroboration.value.transfers,
				lookupInput.purpose,
			);
			if (!transfersMatch(relevant, secondRelevant)) {
				throw new ProviderUnavailableError({ source: corroboration.source });
			}
		}
		return {
			status: "final",
			transfers: relevant.map((transfer) =>
				toTransferFact(transfer, {
					source: first.source,
					sources: configured.sources,
					trust: "final",
				}),
			),
		};
	};

	const collect: CollectPort = {
		describePayment: (payment) => family.describePayment(payment),
		normalizePayer: (network, value) => {
			if (!byId.has(network)) return null;
			return family.canonicalAddress(network, value);
		},
		normalizeTransaction: (network, value) => {
			if (!byId.has(network)) return null;
			return family.canonicalTransaction(network, value);
		},
		prepare: (prepareInput) => {
			const configured = byId.get(prepareInput.network);
			if (configured === undefined) {
				return {
					type: "refused",
					code: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
				};
			}
			const asset = configured.assets.find(
				(candidate) => candidate.id === prepareInput.assetId,
			);
			if (asset === undefined) {
				return {
					type: "refused",
					code: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
				};
			}
			const amountError = validateStablecoinPrepareAmount(
				prepareInput.expectedAmount,
				prepareInput.offset,
				{ step: asset.step, min: asset.min, max: asset.max_amount },
			);
			if (amountError !== null) {
				return { type: "refused", code: amountError };
			}
			const amount = prepareInput.expectedAmount + prepareInput.offset;
			const reference = family.reference
				? family.reference(prepareInput.entropy)
				: undefined;
			const nextAction =
				reference !== undefined
					? family.describePayment({
							network: configured.network.id,
							asset: asset.id,
							recipient: configured.receivingAccount,
							amount,
							reference,
						})
					: family.describePayment({
							network: configured.network.id,
							asset: asset.id,
							recipient: configured.receivingAccount,
							amount,
						});
			return {
				type: "prepared",
				amount,
				account: configured.receivingAccount,
				matchKeys: matchKeysForAttempt({
					assetId: asset.id,
					recipient: configured.receivingAccount,
					amount,
					reference: nextAction.reference,
				}),
				nextAction,
			};
		},
		lookup,
		refundDestination: ({ network, destination, payer }) => {
			const configured = byId.get(network);
			if (configured === undefined)
				return { type: "refused", reason: "invalid" };
			const problem = family.destinationProblem(network, destination);
			if (problem !== null) return { type: "refused", reason: problem };
			const address = family.canonicalAddress(network, destination);
			if (address === null) return { type: "refused", reason: "invalid" };
			const canonical = (value: string) =>
				family.canonicalAddress(network, value);
			if (
				configured.assets.some(
					(asset) => canonical(asset.canonicalAddress) === address,
				)
			) {
				return { type: "refused", reason: "token_contract" };
			}
			if (canonical(configured.receivingAccount) === address) {
				return { type: "refused", reason: "receiving_account" };
			}
			const payerAddress = payer === null ? null : canonical(payer);
			if (
				payerAddress !== null &&
				isLookAlikeAddress(
					family.addressBody(network, address),
					family.addressBody(network, payerAddress),
				)
			) {
				return { type: "refused", reason: "look_alike" };
			}
			return {
				type: "accepted",
				address,
				matchesPayer: payerAddress === address,
			};
		},
	};

	const observe: ObservePort = {
		streams: () => streams,
		head: async (streamId, now, signal) => {
			const configured = byId.get(streamId);
			if (configured === undefined) {
				throw new ProviderUnavailableError();
			}
			return verifiedFinalHead(configured, now, signal);
		},
		scan: async (
			scanInput: ScanInput,
			signal: AbortSignal,
		): Promise<ScanResult> => {
			const configured = byId.get(scanInput.stream);
			if (configured === undefined) {
				throw new ProviderUnavailableError();
			}
			if (scanInput.upTo.order < scanInput.after.order) {
				return {
					facts: [],
					dropped: [],
					next: scanInput.after,
					nextTime: null,
				};
			}
			const facts: TransferFact[] = [];
			let lowestNextHeight: bigint | null = null;
			let lowestNextToken = scanInput.after.token;
			let nextTime: Date | null = null;

			if (scanInput.upTo.order > scanInput.after.order) {
				for (const asset of configured.assets) {
					const scanned = await scanAssetVerified(
						configured,
						asset,
						scanInput.after.token,
						scanInput.upTo.token,
						signal,
					);
					if (
						lowestNextHeight === null ||
						scanned.value.nextHeight < lowestNextHeight
					) {
						lowestNextHeight = scanned.value.nextHeight;
						lowestNextToken = scanned.value.next;
						nextTime = scanned.value.nextTime;
					}
					const relevant = filterRelevantTransfers(
						configured,
						scanned.value.transfers,
					);
					for (const transfer of relevant) {
						facts.push(
							toTransferFact(transfer, {
								source: scanned.source,
								sources: configured.sources,
								trust: "final",
							}),
						);
					}
				}
			}

			const finalHeight = lowestNextHeight ?? scanInput.after.order;
			const finalToken =
				lowestNextHeight === null ? scanInput.after.token : lowestNextToken;

			let unfinalScanned = false;
			if (
				family.scanUnfinal !== undefined &&
				finalHeight >= scanInput.upTo.order
			) {
				unfinalScanned = true;
				const scanUnfinal = family.scanUnfinal.bind(family);
				for (const asset of configured.assets) {
					try {
						const unfinal = await pool.runAcrossSources(
							configured.network.id,
							(source, requestSignal) =>
								scanUnfinal(
									{
										network: configured.network.id,
										asset: asset.id,
										recipient: configured.receivingAccount,
										after: finalToken,
										source,
									},
									requestSignal,
								),
							signal,
						);
						const relevant = filterRelevantTransfers(
							configured,
							unfinal.value.transfers,
						);
						for (const transfer of relevant) {
							facts.push(
								toTransferFact(transfer, {
									source: unfinal.source,
									sources: configured.sources,
									trust: "seen",
									finality: {
										reached: transfer.blockRef,
										target: unfinal.value.target,
									},
								}),
							);
						}
					} catch (error) {
						unfinalScanned = false;
						if (signal.aborted) {
							throw error instanceof ProviderUnavailableError
								? error
								: new ProviderUnavailableError();
						}
					}
				}
			}

			return {
				facts,
				dropped: droppedPendingReceipts(
					scanInput.pending,
					facts,
					unfinalScanned,
				),
				next: { order: finalHeight, token: finalToken },
				nextTime,
			};
		},
	};

	const check = async (
		checkInput: NetworkCheckInput,
		signal: AbortSignal,
	): Promise<NetworkCheck> => {
		const configured = byId.get(checkInput.network);
		if (configured === undefined) {
			return {
				outcome: "failed",
				code: "STABLECOIN_NETWORK_UNCONFIGURED",
				results: [],
				latestTime: null,
				holdSettlement: false,
			};
		}
		const runs: SourceCheckRun[] = await runSourceChecks(
			configured,
			signal,
			(source) =>
				family.check(
					{
						network: configured.network.id,
						source,
						doctor: checkInput.doctor === true,
					},
					signal,
				),
		);
		return foldSourceChecks(runs);
	};

	const x402Check = async (
		checkInput: { network: string },
		signal: AbortSignal,
	): Promise<X402NetworkCheck | null> => {
		const configured = byId.get(checkInput.network);
		const checkX402 = family.checkX402?.bind(family);
		const [x402Asset] =
			configured?.assets.filter((asset) => asset.x402 !== undefined) ?? [];
		if (
			configured === undefined ||
			checkX402 === undefined ||
			x402Asset === undefined
		) {
			return null;
		}
		const runs = await runSourceChecks(configured, signal, (source) =>
			checkX402({ network: configured.network.id, source }, signal),
		);
		return {
			network: x402NetworkOf(x402Asset),
			check: foldSourceChecks(runs),
		};
	};

	const adapter: PaymentProviderAdapter = {
		id,
		describe: () => description,
		observe,
		errors: STABLECOIN_PROVIDER_ERRORS,
		check,
		x402Check,
		readsRetried: true,
	};
	if (input.watchOnly !== true) {
		adapter.collect = collect;
		const authorization = createX402Authorization({ family, networks, pool });
		if (authorization !== undefined) adapter.authorization = authorization;
	}
	return adapter;
};
