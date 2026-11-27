export type HexString = `0x${string}`;

export interface ViemTransport {
	readonly __viemTransport?: never;
}

export interface ViemAbiEvent {
	readonly type?: string;
	readonly name?: string;
}

export interface ViemBlock {
	readonly number: bigint | null;
	readonly hash: HexString | null;
	readonly timestamp: bigint;
}

export interface ViemRawLog {
	readonly address: HexString;
	readonly data: HexString;
	readonly topics: readonly HexString[];
	readonly blockNumber: bigint | null;
	readonly blockHash: HexString | null;
	readonly transactionHash: HexString | null;
	readonly logIndex: number | null;
	readonly removed?: boolean;
}

export interface ViemTransferLog extends ViemRawLog {
	readonly args?: {
		readonly from?: HexString;
		readonly to?: HexString;
		readonly value?: bigint;
	};
}

export interface ViemTransactionReceipt {
	readonly status: "success" | "reverted" | string;
	readonly blockNumber: bigint;
	readonly blockHash: HexString;
	readonly transactionHash: HexString;
	readonly logs: readonly ViemRawLog[];
}

export interface ViemPublicClient {
	getChainId(): Promise<number>;
	getBlock(
		args:
			| { readonly blockTag: "finalized" | "latest" | "safe" }
			| { readonly blockNumber: bigint }
			| { readonly blockHash: HexString },
	): Promise<ViemBlock>;
	getLogs(args: {
		readonly address: HexString;
		readonly event: ViemAbiEvent;
		readonly args?: { readonly to?: HexString };
		readonly fromBlock: bigint;
		readonly toBlock: bigint;
	}): Promise<readonly ViemTransferLog[]>;
	getTransactionReceipt(args: {
		readonly hash: HexString;
	}): Promise<ViemTransactionReceipt>;
	getCode(args: {
		readonly address: HexString;
	}): Promise<HexString | undefined>;
	call?(args: {
		readonly to: HexString;
		readonly data: HexString;
	}): Promise<{ readonly data?: HexString }>;
	getStorageAt?(args: {
		readonly address: HexString;
		readonly slot: HexString;
	}): Promise<HexString | undefined>;
}

export interface ViemModule {
	readonly __loadedPeerModule?: never;
	createPublicClient(parameters: {
		readonly transport: ViemTransport;
	}): ViemPublicClient;
	http(
		url: string,
		config?: {
			readonly retryCount?: number;
			readonly fetchFn?: (
				input: string | URL | Request,
				init?: RequestInit,
			) => Promise<Response>;
		},
	): ViemTransport;
	parseAbiItem(signature: string): ViemAbiEvent;
	decodeEventLog(parameters: {
		readonly abi: readonly ViemAbiEvent[];
		readonly data: HexString;
		readonly topics: readonly HexString[];
		readonly strict?: boolean;
	}): {
		readonly eventName: string;
		readonly args: {
			readonly from?: HexString;
			readonly to?: HexString;
			readonly value?: bigint;
		};
	};
}
