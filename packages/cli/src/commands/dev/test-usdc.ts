export const EVM_LOCAL_NETWORK_ID = "eip155:31337" as const;
export const EVM_LOCAL_NETWORK_SLUG = "evm_local" as const;
export const EVM_LOCAL_CHAIN_ID = 31337;
export const EVM_LOCAL_USDC_ADDRESS =
	"0x5FbDB2315678afecb367f032d93F642f64180aa3" as const;

export const ANVIL_DEFAULT_HOST = "127.0.0.1";
export const ANVIL_DEFAULT_PORT = 8545;
export const ANVIL_DEFAULT_RPC_URL = `http://${ANVIL_DEFAULT_HOST}:${ANVIL_DEFAULT_PORT}`;

export const ANVIL_MERCHANT_ADDRESS =
	"0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

export const ANVIL_BUYER_ACCOUNTS = [
	"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
	"0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
	"0x90F79bf6EB2c4f870365E785982E1f101E93b906",
] as const;

export const TEST_USDC_DECIMALS = 6;
export const DEFAULT_FUND_USDC_BASE_UNITS = 1_000_000_000n;
const MAX_UINT256 = (1n << 256n) - 1n;

export const TEST_USDC_RUNTIME_BYTECODE =
	"0x600436106100875760003560e01c8063a9059cbb146101c357806340c10f191461014557806370a082311461011557806318160ddd146100a1578063313ce5671461008c57806395d89b41146100ad57806306fdde03146100e15780635c975abb14610097578063fe575a8714610097578063e47d606014610097578063dd644f7214610097575b600080fd5b600660005260206000f35b6000805260206000f35b60005460005260206000f35b602060005260046020527f555344430000000000000000000000000000000000000000000000000000000060405260606000f35b602060005260086020527f55534420436f696e00000000000000000000000000000000000000000000000060405260606000f35b60043573ffffffffffffffffffffffffffffffffffffffff16600052600160205260406000205460005260206000f35b60043573ffffffffffffffffffffffffffffffffffffffff16602435816000526001602052604060002080548201808390106100875790556000548101808290106100875760005560005260007fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef60206000a3600160005260206000f35b60043573ffffffffffffffffffffffffffffffffffffffff166024353360005260016020526040600020805482811061008757829003905581600052600160205260406000208054820180839010610087579055600052337fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef60206000a3600160005260206000f3" as const;

export const TEST_USDC_ABI = [
	"function decimals() view returns (uint8)",
	"function name() view returns (string)",
	"function symbol() view returns (string)",
	"function totalSupply() view returns (uint256)",
	"function balanceOf(address account) view returns (uint256)",
	"function mint(address to, uint256 amount) returns (bool)",
	"function transfer(address to, uint256 amount) returns (bool)",
	"function paused() view returns (bool)",
	"function isBlacklisted(address account) view returns (bool)",
	"event Transfer(address indexed from, address indexed to, uint256 value)",
] as const;

const EVM_ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export const isEvmAddress = (value: string): boolean =>
	EVM_ADDRESS_PATTERN.test(value.trim());

const padAddress = (address: string): string =>
	address.trim().toLowerCase().slice(2).padStart(64, "0");

const padUint256 = (value: bigint): string =>
	value.toString(16).padStart(64, "0");

export const encodeMintCalldata = (to: string, amount: bigint): string =>
	`0x40c10f19${padAddress(to)}${padUint256(amount)}`;

export const encodeTransferCalldata = (to: string, amount: bigint): string =>
	`0xa9059cbb${padAddress(to)}${padUint256(amount)}`;

export const encodeBalanceOfCalldata = (account: string): string =>
	`0x70a08231${padAddress(account)}`;

export const parseUsdcAmountToBaseUnits = (raw: string): bigint | null => {
	const trimmed = raw.trim();
	const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(trimmed);
	if (match === null) return null;
	const whole = BigInt(match[1] ?? "0");
	const frac = (match[2] ?? "").padEnd(TEST_USDC_DECIMALS, "0");
	const total = whole * 1_000_000n + BigInt(frac);
	return total > 0n && total <= MAX_UINT256 ? total : null;
};

export const parseBaseUnits = (raw: string): bigint | null => {
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) return null;
	const value = BigInt(trimmed);
	return value > 0n && value <= MAX_UINT256 ? value : null;
};

export const formatUsdcBaseUnits = (baseUnits: bigint): string => {
	const digits = baseUnits.toString().padStart(TEST_USDC_DECIMALS + 1, "0");
	const split = digits.length - TEST_USDC_DECIMALS;
	return `${digits.slice(0, split)}.${digits.slice(split)}`;
};
