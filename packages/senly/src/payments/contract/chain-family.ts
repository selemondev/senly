import type {
	DoctorResult,
	NextActionBody,
	RefundDestinationRefusal,
} from "./ports";

export type NetworkId = string;

export type AssetId = string;

export type FamilyPosition = string;

export interface ConfiguredNetwork {
	id: NetworkId;
	sources: number;
}

export type PaymentInstructions = Extract<
	NextActionBody,
	{ type: "send_transfer" }
>;

export interface ObservedTransfer {
	network: NetworkId;
	assetId: AssetId;
	txId: string;
	eventIndex: number;
	from: string;
	to: string;
	amount: bigint;
	references: readonly string[];
	authorizationNonce?: string;
	blockRef: bigint;
	blockId: string;
	blockTime: Date;
}

export interface ChainFamily {
	family: string;
	networks(): readonly ConfiguredNetwork[];
	canonicalAddress(network: NetworkId, value: string): string | null;
	addressBody(network: NetworkId, canonical: string): string;
	destinationProblem(
		network: NetworkId,
		value: string,
	): Extract<
		RefundDestinationRefusal,
		"invalid" | "checksum" | "zero_address"
	> | null;
	canonicalTransaction(network: NetworkId, value: string): string | null;
	simulatedAccount(seed: Uint8Array): string;
	reference?(entropy: Uint8Array): string;
	describePayment(input: {
		network: NetworkId;
		asset: AssetId;
		recipient: string;
		amount: bigint;
		reference?: string;
	}): PaymentInstructions;
	finalHead(
		input: { network: NetworkId; source: number },
		signal: AbortSignal,
	): Promise<{
		position: FamilyPosition;
		height: bigint;
		blockId: string;
		blockTime: Date;
	}>;
	scan(
		input: {
			network: NetworkId;
			asset: AssetId;
			recipient: string;
			after: FamilyPosition;
			upTo: FamilyPosition;
			source: number;
		},
		signal: AbortSignal,
	): Promise<{
		transfers: readonly ObservedTransfer[];
		upToBlockId: string | null;
		next: FamilyPosition;
		nextHeight: bigint;
		nextTime: Date | null;
	}>;
	scanUnfinal?(
		input: {
			network: NetworkId;
			asset: AssetId;
			recipient: string;
			after: FamilyPosition;
			source: number;
		},
		signal: AbortSignal,
	): Promise<{ transfers: readonly ObservedTransfer[]; target: bigint }>;
	lookup(
		input: { network: NetworkId; txId: string; source: number },
		signal: AbortSignal,
	): Promise<
		| { status: "final"; transfers: readonly ObservedTransfer[] }
		| { status: "pending"; transfers: readonly ObservedTransfer[] }
		| { status: "reverted" }
		| { status: "not_found" }
	>;
	check(
		input: { network: NetworkId; source: number; doctor?: boolean },
		signal: AbortSignal,
	): Promise<readonly DoctorResult[]>;
	checkX402?(
		input: { network: NetworkId; source: number },
		signal: AbortSignal,
	): Promise<readonly DoctorResult[]>;
	authorizationState?(
		input: {
			network: NetworkId;
			asset: AssetId;
			authorizer: string;
			nonce: string;
			source: number;
		},
		signal: AbortSignal,
	): Promise<boolean>;
}
