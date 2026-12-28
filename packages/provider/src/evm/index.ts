import { evmCatalogEntry } from "../stablecoins/catalog";
import {
	createEvmAdapterFromEnv,
	createWatchOnlyEvmAdapterFromEnv,
	isViemModule,
} from "../stablecoins/evm";
import { defineTransferProvider } from "../stablecoins/transfer";

export * from "../stablecoins/evm";
export const evm = () =>
	defineTransferProvider(
		evmCatalogEntry,
		({ env, report, peer, now, pins, watchOnly }) => {
			const viem = peer("viem");
			if (!isViemModule(viem)) throw new TypeError("Invalid viem package.");
			if (watchOnly)
				return createWatchOnlyEvmAdapterFromEnv({
					env,
					report,
					viem,
					now,
					pins,
				});
			return createEvmAdapterFromEnv({ env, report, viem, now });
		},
	);

export type {
	HexString,
	ViemPublicClient,
	ViemRawLog,
	ViemTransferLog,
} from "../stablecoins/evm/viem-types";
