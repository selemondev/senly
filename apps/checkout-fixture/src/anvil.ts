export const ANVIL_PATH = "/anvil";

export const ANVIL_SENDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

export type AnvilParam = string | boolean | Readonly<Record<string, string>>;

export type AnvilLog = {
	address: string;
	topics: readonly string[];
	data: string;
};

export type AnvilReceipt = {
	status: string;
	logs: readonly AnvilLog[];
};

type AnvilEnvelope<T> = {
	result?: T;
	error?: { code: number; message: string };
};

let requestId = 0;

export async function anvilRpc<T>(
	method: string,
	params: readonly AnvilParam[],
): Promise<T> {
	requestId += 1;
	const response = await fetch(ANVIL_PATH, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
	});
	// SAFETY: anvil answers with a JSON-RPC 2.0 envelope.
	const payload = (await response.json()) as AnvilEnvelope<T>;
	if (payload.error) throw new Error(payload.error.message);
	// SAFETY: a JSON-RPC 2.0 envelope without `error` carries the result.
	return payload.result as T;
}

const TRANSFER_TOPIC =
	"0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export async function transferLanded(input: {
	txId: string;
	assetId: string;
	to: string;
	amount: string;
}): Promise<boolean> {
	const receipt = await anvilRpc<AnvilReceipt | null>(
		"eth_getTransactionReceipt",
		[input.txId],
	);
	if (receipt === null || receipt.status !== "0x1") return false;
	const recipient = input.to.slice(2).toLowerCase().padStart(64, "0");
	return receipt.logs.some(
		(log) =>
			input.assetId
				.toLowerCase()
				.endsWith(`/erc20:${log.address.toLowerCase()}`) &&
			log.topics[0] === TRANSFER_TOPIC &&
			log.topics[2]?.slice(2).toLowerCase() === recipient &&
			BigInt(log.data) === BigInt(input.amount),
	);
}
