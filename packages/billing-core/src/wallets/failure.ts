export class WalletRpcError extends Error {
	readonly code: number | null;

	constructor(message: string, code: number | null) {
		super(message);
		this.name = "WalletRpcError";
		this.code = code;
	}
}

export function walletFailure(cause: unknown): Error {
	if (cause instanceof Error) return cause;
	if (!(cause instanceof Object))
		return new WalletRpcError(String(cause), null);
	const code = "code" in cause ? Number(cause.code) : Number.NaN;
	return new WalletRpcError(
		"message" in cause
			? String(cause.message)
			: "The wallet answered with an error.",
		Number.isInteger(code) ? code : null,
	);
}
