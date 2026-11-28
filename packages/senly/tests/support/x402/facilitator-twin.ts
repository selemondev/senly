import { randomBytes } from "node:crypto";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";

import {
	decodeFunctionResult,
	encodeFunctionData,
	keccak256,
	parseAbi,
	parseGwei,
	parseSignature,
	recoverTypedDataAddress,
	type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as z from "zod";

import type { ConfiguredX402Facilitator } from "@/core/payments/x402/facilitator-settings";
import type { AnvilHarness } from "@/test-support/evm/anvil-harness";

export const EIP3009_TOKEN_ABI = parseAbi([
	"function mint(address to, uint256 value)",
	"function name() view returns (string)",
	"function version() view returns (string)",
	"function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
	TransferWithAuthorization: [
		{ name: "from", type: "address" },
		{ name: "to", type: "address" },
		{ name: "value", type: "uint256" },
		{ name: "validAfter", type: "uint256" },
		{ name: "validBefore", type: "uint256" },
		{ name: "nonce", type: "bytes32" },
	],
} as const;

const hex = (pattern: RegExp) =>
	z
		.string()
		.regex(pattern)
		.transform((value): Hex => `0x${value.slice(2)}`);

const address = hex(/^0x[0-9a-fA-F]{40}$/);

const requirementsSchema = z.object({
	scheme: z.literal("exact"),
	network: z.string().regex(/^eip155:[0-9]+$/),
	amount: z.string(),
	asset: address,
	payTo: address,
	extra: z.object({ name: z.string(), version: z.string() }),
});

const exchangeSchema = z.object({
	x402Version: z.literal(2),
	paymentRequirements: requirementsSchema,
	paymentPayload: z.object({
		x402Version: z.literal(2),
		payload: z.object({
			signature: hex(/^0x[0-9a-fA-F]+$/),
			authorization: z.object({
				from: address,
				to: address,
				value: z.string(),
				validAfter: z.string(),
				validBefore: z.string(),
				nonce: hex(/^0x[0-9a-fA-F]{64}$/),
			}),
		}),
	}),
});

type Exchange = z.infer<typeof exchangeSchema>;

type SignedTransfer = {
	readonly raw: Hex;
	readonly call: { readonly from: Hex; readonly to: Hex; readonly data: Hex };
};

export type FacilitatorSettleAnswer =
	| "success"
	| "settlement_pending"
	| "rejected"
	| "timeout";

export type FacilitatorBroadcast = "now" | "held" | "none";

export interface FacilitatorFaults {
	/** Every endpoint drops the connection without an HTTP answer. */
	down: boolean;
	/** What `/settle` answers. `timeout` never answers; the caller's timeout ends the call. */
	answer: FacilitatorSettleAnswer;
	/** `now` broadcasts and mines the transfer, `held` signs it and keeps it for `broadcastHeld`, `none` signs nothing and answers a made-up hash. */
	broadcast: FacilitatorBroadcast;
}

export interface FacilitatorTwin {
	readonly settings: ConfiguredX402Facilitator;
	readonly calls: { supported: number; verify: number; settle: number };
	readonly faults: FacilitatorFaults;
	/** Hashes of the transfers this facilitator broadcast, in order. */
	readonly landed: readonly string[];
	/** Broadcasts every held transfer, as a facilitator that sends late after the attempt failed. */
	broadcastHeld(): Promise<readonly string[]>;
	reset(): void;
	close(): Promise<void>;
}

const HEALTHY: FacilitatorFaults = {
	down: false,
	answer: "success",
	broadcast: "now",
};

const madeUpHash = () => `0x${randomBytes(32).toString("hex")}`;

const readBody = async (request: IncomingMessage): Promise<string> => {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(Buffer.from(chunk));
	return Buffer.concat(chunks).toString("utf8");
};

type WireValue =
	| string
	| number
	| boolean
	| null
	| readonly WireValue[]
	| { readonly [key: string]: WireValue };

const answerJson = (
	response: ServerResponse,
	status: number,
	body: { readonly [key: string]: WireValue },
) => {
	response.writeHead(status, { "content-type": "application/json" });
	response.end(JSON.stringify(body));
};

/** An x402 v2 facilitator over HTTP that really submits `transferWithAuthorization` to anvil. */
export const createFacilitatorTwin = async (input: {
	anvil: AnvilHarness;
	network: string;
	confirmations?: number;
}): Promise<FacilitatorTwin> => {
	const { anvil } = input;
	const confirmations = input.confirmations ?? 3;
	const calls = { supported: 0, verify: 0, settle: 0 };
	const faults: FacilitatorFaults = { ...HEALTHY };
	const landed: string[] = [];
	const held: SignedTransfer[] = [];
	const settledNonces = new Set<string>();
	const hanging = new Set<ServerResponse>();

	const readString = async (token: Hex, functionName: "name" | "version") =>
		decodeFunctionResult({
			abi: EIP3009_TOKEN_ABI,
			functionName,
			data: await anvil.rpc<Hex>("eth_call", [
				{
					to: token,
					data: encodeFunctionData({ abi: EIP3009_TOKEN_ABI, functionName }),
				},
				"latest",
			]),
		});

	const invalidReason = async (exchange: Exchange): Promise<string | null> => {
		const required = exchange.paymentRequirements;
		const { authorization, signature } = exchange.paymentPayload.payload;
		const signer = await recoverTypedDataAddress({
			domain: {
				name: await readString(required.asset, "name"),
				version: await readString(required.asset, "version"),
				chainId: anvil.chainId,
				verifyingContract: required.asset,
			},
			types: TRANSFER_WITH_AUTHORIZATION_TYPES,
			primaryType: "TransferWithAuthorization",
			message: {
				from: authorization.from,
				to: authorization.to,
				value: BigInt(authorization.value),
				validAfter: BigInt(authorization.validAfter),
				validBefore: BigInt(authorization.validBefore),
				nonce: authorization.nonce,
			},
			signature,
		}).catch(() => null);
		if (
			signer === null ||
			signer.toLowerCase() !== authorization.from.toLowerCase()
		)
			return "invalid_exact_evm_payload_signature";
		if (authorization.to.toLowerCase() !== required.payTo.toLowerCase())
			return "invalid_exact_evm_payload_recipient_mismatch";
		if (authorization.value !== required.amount)
			return "invalid_exact_evm_payload_authorization_value";
		const now = BigInt(Math.floor(Date.now() / 1000));
		if (BigInt(authorization.validBefore) <= now)
			return "invalid_exact_evm_payload_authorization_valid_before";
		if (BigInt(authorization.validAfter) > now)
			return "invalid_exact_evm_payload_authorization_valid_after";
		if (settledNonces.has(authorization.nonce.toLowerCase()))
			return "invalid_exact_evm_payload_authorization_nonce_used";
		return null;
	};

	const signTransfer = async (exchange: Exchange): Promise<SignedTransfer> => {
		const { authorization, signature } = exchange.paymentPayload.payload;
		const { v, r, s } = parseSignature(signature);
		const sender = privateKeyToAccount(generatePrivateKey());
		await anvil.rpc("anvil_setBalance", [sender.address, "0xde0b6b3a7640000"]);
		const call = {
			from: sender.address,
			to: exchange.paymentRequirements.asset,
			data: encodeFunctionData({
				abi: EIP3009_TOKEN_ABI,
				functionName: "transferWithAuthorization",
				args: [
					authorization.from,
					authorization.to,
					BigInt(authorization.value),
					BigInt(authorization.validAfter),
					BigInt(authorization.validBefore),
					authorization.nonce,
					Number(v),
					r,
					s,
				],
			}),
		};
		const raw = await sender.signTransaction({
			chainId: anvil.chainId,
			nonce: 0,
			to: call.to,
			gas: 200_000n,
			maxFeePerGas: parseGwei("100"),
			maxPriorityFeePerGas: parseGwei("1"),
			data: call.data,
		});
		return { raw, call };
	};

	const broadcast = async ({ raw, call }: SignedTransfer): Promise<string> => {
		const hash = (
			await anvil.rpc<string>("eth_sendRawTransaction", [raw])
		).toLowerCase();
		await anvil.mine(confirmations);
		const receipt = await anvil.rpc<{ status: string }>(
			"eth_getTransactionReceipt",
			[hash],
		);
		if (receipt.status !== "0x1") {
			const reason = await anvil.rpc("eth_call", [call, "latest"]).then(
				() => "no revert on replay",
				(error: Error) => error.message,
			);
			throw new Error(`transferWithAuthorization ${hash} reverted: ${reason}`);
		}
		landed.push(hash);
		return hash;
	};

	const settle = async (exchange: Exchange, response: ServerResponse) => {
		const { authorization } = exchange.paymentPayload.payload;
		const network = exchange.paymentRequirements.network;
		const payer = authorization.from;
		const refused = await invalidReason(exchange);
		if (refused !== null) {
			answerJson(response, 200, {
				success: false,
				errorReason: refused,
				payer,
				transaction: "",
				network,
			});
			return;
		}
		let transaction = madeUpHash();
		if (faults.broadcast !== "none") {
			settledNonces.add(authorization.nonce.toLowerCase());
			const signed = await signTransfer(exchange);
			if (faults.broadcast === "now") transaction = await broadcast(signed);
			else {
				held.push(signed);
				transaction = keccak256(signed.raw);
			}
		}
		switch (faults.answer) {
			case "timeout":
				hanging.add(response);
				return;
			case "success":
				answerJson(response, 200, {
					success: true,
					payer,
					transaction,
					network,
					amount: exchange.paymentRequirements.amount,
				});
				return;
			case "settlement_pending":
				answerJson(response, 200, {
					success: false,
					errorReason: "settlement_pending",
					payer,
					transaction,
					network,
				});
				return;
			case "rejected":
				answerJson(response, 200, {
					success: false,
					errorReason: "unexpected_settle_error",
					payer,
					transaction: "",
					network,
				});
		}
	};

	const route = async (request: IncomingMessage, response: ServerResponse) => {
		const path = new URL(request.url ?? "/", "http://twin").pathname;
		if (path === "/supported" && request.method === "GET") {
			calls.supported += 1;
			if (faults.down) return request.socket.destroy();
			answerJson(response, 200, {
				kinds: [{ x402Version: 2, scheme: "exact", network: input.network }],
				extensions: [],
				signers: {},
			});
			return;
		}
		if (
			(path !== "/verify" && path !== "/settle") ||
			request.method !== "POST"
		) {
			answerJson(response, 404, { error: "not_found" });
			return;
		}
		const body = await readBody(request);
		if (path === "/verify") calls.verify += 1;
		else calls.settle += 1;
		if (faults.down) return request.socket.destroy();
		const parsed = exchangeSchema.safeParse(JSON.parse(body));
		if (!parsed.success) {
			answerJson(response, 400, { error: "invalid_payload" });
			return;
		}
		if (path === "/settle") return settle(parsed.data, response);
		const refused = await invalidReason(parsed.data);
		answerJson(response, 200, {
			isValid: refused === null,
			...(refused !== null && { invalidReason: refused }),
			payer: parsed.data.paymentPayload.payload.authorization.from,
		});
	};

	const server = createServer((request, response) => {
		route(request, response).catch((error: Error) => {
			if (!response.headersSent) {
				answerJson(response, 500, {
					error: error.message,
				});
			}
		});
	});
	const listening = Promise.withResolvers<void>();
	server.listen(0, "127.0.0.1", listening.resolve);
	await listening.promise;
	const { port } = z.object({ port: z.number() }).parse(server.address());
	const url = `http://127.0.0.1:${port}`;

	return {
		settings: { state: "configured", url, origin: url, token: null },
		calls,
		faults,
		landed,
		broadcastHeld: async () => {
			const sent: string[] = [];
			for (const signed of held.splice(0)) sent.push(await broadcast(signed));
			return sent;
		},
		reset: () => {
			Object.assign(faults, HEALTHY);
			held.length = 0;
		},
		close: async () => {
			for (const response of hanging) response.destroy();
			hanging.clear();
			server.closeAllConnections();
			const closed = Promise.withResolvers<void>();
			server.close(() => closed.resolve());
			await closed.promise;
		},
	};
};
