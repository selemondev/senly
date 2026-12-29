import type {
	AttemptFlow,
	PaymentProviderAdapter,
	ProviderPortName,
} from "../stablecoins/contract";

export type EnvSnapshot = Readonly<Record<string, string>>;

export type InstanceMode = "live" | "test";

export type ProviderPort = Extract<
	ProviderPortName,
	"collect" | "refund" | "payout"
>;

export interface EnvironmentCondition {
	readonly accepts: (
		environment: Readonly<Record<string, string | undefined>>,
	) => boolean;
	readonly errorMessage: string;
}

export interface CatalogVariable {
	name: string;
	secret: boolean;
	summary?: string;
	valueType?: "string" | "secret" | "url" | "enum" | "boolean";
	allowedValues?: readonly string[];
	publicPreview?: true;
	exampleValue?: string;
	condition?: EnvironmentCondition;
}

export interface ProviderEnvironment<Key extends string = string> {
	readonly key: Key;
	readonly name: string;
	readonly variables: readonly CatalogVariable[];
	readonly template?: readonly {
		readonly key: string;
		readonly value: string;
	}[];
}

export type Requirement =
	| { type: "all"; variables: readonly string[] }
	| { type: "one_of"; variables: readonly string[] }
	| {
			type: "fallback";
			prefer: readonly Requirement[];
			otherwise: readonly Requirement[];
	  };

export interface VariableGroup {
	name: string;
	port: ProviderPort;
	warnWhenUnset: boolean;
	requirements: readonly Requirement[];
}

export interface ValidationContext {
	baseURL: string | null;
}

export type VariableIssue = Extract<
	Reason,
	{ type: "missing_variable" | "invalid_variable" }
>;

export interface CatalogAsset {
	symbol: string;
	unit: string;
}

export interface CatalogNetwork {
	normalizePhone?: (value: string) => string | null;
	id: string;
	slug: string;
	name: string;
	local?: boolean;
	flow?: Exclude<AttemptFlow, "UNSOLICITED">;
	assets: readonly CatalogAsset[];
	assetSelection: boolean;
	unissuedAssetCode?: InvalidVariableCode;
	unissuedAssetSymbols?: readonly string[];
	receivingAccountVariable: string | null;
	canonicalAccount?: (value: string) => string | null;
	explorerTxTemplate?: string | null;
	mode: (env: EnvSnapshot) => InstanceMode;
	required: VariableGroup;
	optional: readonly VariableGroup[];
	validate: (
		env: EnvSnapshot,
		context: ValidationContext,
	) => readonly VariableIssue[];
}

export interface CatalogPeer {
	name: string;
	range: string;
	purpose: string;
	// STRUCTURAL: dynamic import() resolves an arbitrary optional peer package module whose exports vary per package.
	load: () => Promise<unknown>;
}

export interface CatalogEntry<
	TwinInput = never,
	TwinAdapter extends PaymentProviderAdapter = PaymentProviderAdapter,
> extends ProviderEnvironment {
	adapterId: string;
	browserTransports: readonly "walletconnect"[];
	peers: readonly CatalogPeer[];
	networks: readonly CatalogNetwork[];
	twin?: (input: TwinInput) => Promise<TwinAdapter>;
}

export type Catalog = readonly CatalogEntry[];

export interface NetworkDirectoryEntry {
	readonly id: string;
	readonly name: string;
	readonly provider: string;
	readonly explorerTxTemplate?: string | null;
}

export type NetworkDirectory = readonly NetworkDirectoryEntry[];

export type InvalidVariableCode =
	| "PROVIDER_CONFIG_INVALID"
	| "DARAJA_ENVIRONMENT_UNKNOWN"
	| "DARAJA_API_URL_INVALID"
	| "DARAJA_API_URL_LOCAL_IN_PRODUCTION"
	| "DARAJA_PRODUCTION_HOST_OUTSIDE_PRODUCTION"
	| "DARAJA_SANDBOX_SHORT_CODE_IN_PRODUCTION"
	| "DARAJA_SANDBOX_PASS_KEY_IN_PRODUCTION"
	| "CALLBACK_URL_NOT_HTTPS"
	| "ASSETS_EMPTY"
	| "ASSETS_ENTRY_EMPTY"
	| "ASSETS_DUPLICATE"
	| "ASSETS_UNKNOWN"
	| "DARAJA_TRANSACTION_TYPE_UNKNOWN"
	| "DARAJA_TILL_NUMBER_INVALID"
	| "DARAJA_CALLBACK_SOURCE_IPS_INVALID"
	| "STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK"
	| "STABLECOIN_RECEIVING_ADDRESS_INVALID"
	| "STABLECOIN_API_KEY_INVALID"
	| "STABLECOIN_RPC_URL_INVALID"
	| "STABLECOIN_RPC_URL_PUBLIC"
	| "STABLECOIN_REFUND_SOURCES_INVALID"
	| "X402_FACILITATOR_URL_INVALID"
	| "X402_FACILITATOR_URL_NOT_HTTPS"
	| "X402_FACILITATOR_TOKEN_INVALID";

export type Reason =
	| {
			type: "missing_variable";
			variable: string;
			alternatives?: readonly string[];
	  }
	| {
			type: "invalid_variable";
			variable: string;
			code: InvalidVariableCode;
			fix: string;
	  }
	| {
			type: "missing_package";
			package: string;
			install: { npm: string; pnpm: string; yarn: string; bun: string };
	  }
	| { type: "package_load_failed"; package: string; errorClass: string }
	| { type: "test_network_on_live_instance" }
	| { type: "instance_mode_changed"; stored: InstanceMode }
	| { type: "receiving_account_changed" };

export type PeerResult =
	| { type: "loaded" }
	| Extract<Reason, { type: "missing_package" | "package_load_failed" }>;

export type NetworkState =
	| "unset"
	| "mode_blocked"
	| "incomplete"
	| "invalid"
	| "peer_missing"
	| "account_pending"
	| "active";

export interface NetworkReport {
	id: string;
	slug: string;
	name: string;
	mode: InstanceMode;
	assets: readonly string[];
	state: NetworkState;
	ports: readonly (ProviderPort | "observe")[];
	reasons: readonly Reason[];
	warnings: readonly Reason[];
}

export interface ProviderReport {
	readonly testClockOnly?: true;
	callbacks?: readonly {
		automatic?: true;
		name: string;
		method: "GET" | "POST";
		url: string;
	}[];
	key: string;
	name: string;
	adapterId: string;
	status: "active" | "inactive";
	packages: readonly { name: string; range: string; loaded: boolean }[];
	networks: readonly NetworkReport[];
}

/** Which payment providers this instance's environment activates; holds variable names, never their values. */
export interface ProvidersReport {
	mode: InstanceMode | "none";
	storedMode: InstanceMode | null;
	currencies: readonly string[];
	providers: readonly ProviderReport[];
	x402: X402Report;
}

export type X402Report =
	| { state: "unset"; origin: null; reasons: readonly [] }
	| { state: "invalid"; origin: null; reasons: readonly [VariableIssue] }
	| { state: "configured"; origin: string; reasons: readonly [] };

export interface ProviderDescription {
	key: string;
	name: string;
	adapterId: string;
	browserTransports: readonly "walletconnect"[];
	variables: readonly CatalogVariable[];
	packages: readonly { name: string; range: string }[];
	networks: readonly {
		id: string;
		slug: string;
		name: string;
		local?: boolean;
		receivingAccountVariable?: string | null;
		assets: readonly CatalogAsset[];
		variables: readonly string[];
	}[];
}

export interface LoadedPeerModule {
	readonly __loadedPeerModule?: never;
}
