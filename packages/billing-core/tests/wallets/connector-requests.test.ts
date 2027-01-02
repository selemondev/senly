import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const CONNECTOR_FILES = [
	"evm.ts",
	"solana.ts",
	"tron.ts",
	"walletconnect.ts",
	"walletconnect-transport.ts",
	"walletconnect-events.ts",
	"abort.ts",
	"failure.ts",
	"../wallet.ts",
] as const;

const FORBIDDEN_CALLS =
	/\b(?:approve|permit|setApprovalForAll)\b|(?<![A-Za-z0-9])(?:eth_sign|personal_sign|signMessage|signTypedData|signIn|multiSign)|get\w*Approve\w*Instruction|095ea7b3|d505accf|a22cb465/gi;

const ALLOWED_WALLET_METHODS = [
	"eth_accounts",
	"eth_chainId",
	"eth_call",
	"eth_requestAccounts",
	"eth_sendTransaction",
	"solana_signAndSendTransaction",
	"tron_requestAccounts",
	"wallet_switchEthereumChain",
];

function connectorSource(file: string): string {
	return readFileSync(
		new URL(`../../src/wallets/${file}`, import.meta.url),
		"utf8",
	);
}

function literals(source: string, pattern: RegExp): string[] {
	return [...source.matchAll(pattern)].map((match) => match[1] ?? match[0]);
}

describe("wallet connectors ask the wallet only to transfer", () => {
	it.each(CONNECTOR_FILES)(
		"names no approval, permit or message-signing call in %s",
		(file) => {
			expect(literals(connectorSource(file), FORBIDDEN_CALLS)).toEqual([]);
		},
	);

	it("limits wallet requests to accounts, networks, balance reads and transfers", () => {
		const methods = CONNECTOR_FILES.flatMap((file) => {
			const source = connectorSource(file);
			return [
				...literals(source, /(?:method:\s*|_METHOD\s*=\s*)"(\w+)"/g),
				...literals(source, /methods:\s*\[([^\]]*)\]/g).flatMap((list) =>
					literals(list, /"([^"]*)"/g),
				),
			];
		});
		expect(new Set(methods)).toEqual(new Set(ALLOWED_WALLET_METHODS));
	});

	it("limits ERC-20 calls to balance reads and transfers", () => {
		const calls = literals(
			connectorSource("evm.ts"),
			/functionName:\s*"(\w+)"/g,
		);
		expect(new Set(calls)).toEqual(new Set(["balanceOf", "transfer"]));
	});

	it("encodes a TRC-20 transfer as the only Tron contract call", () => {
		const selectors = literals(
			connectorSource("tron.ts"),
			/"(\w+\([\w,]*\))"/g,
		);
		expect(new Set(selectors)).toEqual(new Set(["transfer(address,uint256)"]));
	});

	it("builds TransferChecked as the only Solana token instruction", () => {
		const builders = literals(
			connectorSource("solana.ts"),
			/\b(get\w+Instruction)\b/g,
		);
		expect(new Set(builders)).toEqual(
			new Set(["getTransferCheckedInstruction"]),
		);
	});
});
