import { createHash } from "node:crypto";

import { privateKeyToAddress, sign } from "viem/accounts";
import * as z from "zod";

import {
	canonicalTronAddress,
	tronAddressBody,
	tronAddressFromBody,
} from "../../../src/providers/stablecoins/tron/address";

const PRIVATE_KEY = /^(?:0x)?([0-9a-fA-F]{64})$/;

const blockQuery = z.object({ num: z.number().int().nonnegative() });

const triggerInput = z.object({
	contract: z.string(),
	selector: z.literal("transfer(address,uint256)"),
	feeLimit: z.number().int().positive(),
	parameters: z.tuple([
		z.object({ type: z.literal("address"), value: z.string() }),
		z.object({ type: z.literal("uint256"), value: z.string().regex(/^\d+$/) }),
	]),
	issuer: z.string(),
});

const unsignedTransaction = z
	.object({ txID: z.string(), raw_data_hex: z.string() })
	.loose();

type TronGridRequest =
	| z.infer<typeof blockQuery>
	| z.infer<typeof unsignedTransaction>
	| {
			owner_address: string;
			contract_address: string;
			function_selector: string;
			parameter: string;
			fee_limit: number;
			visible: true;
	  };

const sendInput = z.object({
	contract: z.string(),
	to: z.string(),
	amount: z.string().regex(/^[1-9]\d*$/),
});

const builtTransfer = z.object({
	result: z.object({ result: z.literal(true) }),
	transaction: unsignedTransaction,
});

const broadcastAnswer = z.object({ result: z.literal(true) }).loose();

const TRANSFER_FEE_LIMIT_SUN = 100_000_000;

/** A Tron account that builds, signs and broadcasts TRC-20 transfers through TronGrid; each method takes and answers JSON text. */
export interface TronPayer {
	readonly address: string;
	block(body: string): Promise<string>;
	trigger(body: string): Promise<string>;
	sign(body: string): Promise<string>;
	broadcast(body: string): Promise<string>;
	/** Sends `amount` base units of the TRC-20 `contract` to `to`, the way an exchange withdrawal would, and answers `{ txid }`. */
	send(body: string): Promise<string>;
}

export const createTronPayer = (input: {
	readonly privateKey: string;
	readonly apiUrl: string;
	readonly apiKey: string;
}): TronPayer => {
	const key = PRIVATE_KEY.exec(input.privateKey.trim())?.[1];
	if (key === undefined) {
		throw new Error("The Tron payer key must be 64 hex characters.");
	}
	const privateKey = `0x${key.toLowerCase()}` as const;
	const address = tronAddressFromBody(privateKeyToAddress(privateKey).slice(2));
	if (address === null) throw new Error("The Tron payer key has no address.");

	const post = async (path: string, body: TronGridRequest): Promise<string> => {
		const response = await fetch(new URL(path, input.apiUrl), {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"TRON-PRO-API-KEY": input.apiKey,
			},
			body: JSON.stringify(body),
		});
		const text = await response.text();
		if (!response.ok)
			throw new Error(`${path} answered ${response.status}: ${text}`);
		return text;
	};

	const trigger = (body: string): Promise<string> => {
		const { contract, feeLimit, parameters, issuer, selector } =
			triggerInput.parse(JSON.parse(body));
		const [to, amount] = parameters;
		if (issuer !== address) {
			throw new Error(`The payer is ${address}, not ${issuer}.`);
		}
		if (canonicalTronAddress(to.value) === null) {
			throw new Error(`${to.value} is not a Tron address.`);
		}
		return post("/wallet/triggersmartcontract", {
			owner_address: address,
			contract_address: contract,
			function_selector: selector,
			parameter:
				tronAddressBody(to.value).padStart(64, "0") +
				BigInt(amount.value).toString(16).padStart(64, "0"),
			fee_limit: feeLimit,
			visible: true,
		});
	};

	const signTransaction = async (body: string): Promise<string> => {
		const transaction = unsignedTransaction.parse(JSON.parse(body));
		const digest = createHash("sha256")
			.update(Buffer.from(transaction.raw_data_hex, "hex"))
			.digest("hex");
		if (digest !== transaction.txID) {
			throw new Error("The transaction id does not match its raw data.");
		}
		const signature = await sign({
			hash: `0x${digest}`,
			privateKey,
			to: "hex",
		});
		return JSON.stringify({
			...transaction,
			signature: [signature.slice(2)],
		});
	};

	const broadcast = (body: string): Promise<string> =>
		post(
			"/wallet/broadcasttransaction",
			unsignedTransaction.parse(JSON.parse(body)),
		);

	return {
		address,
		block: (body) =>
			post("/wallet/getblockbynum", blockQuery.parse(JSON.parse(body))),
		trigger,
		sign: signTransaction,
		broadcast,
		send: async (body) => {
			const { contract, to, amount } = sendInput.parse(JSON.parse(body));
			const built = builtTransfer.parse(
				JSON.parse(
					await trigger(
						JSON.stringify({
							contract,
							selector: "transfer(address,uint256)",
							feeLimit: TRANSFER_FEE_LIMIT_SUN,
							parameters: [
								{ type: "address", value: to },
								{ type: "uint256", value: amount },
							],
							issuer: address,
						}),
					),
				),
			);
			const answer = await broadcast(
				await signTransaction(JSON.stringify(built.transaction)),
			);
			const sent = broadcastAnswer.safeParse(JSON.parse(answer));
			if (!sent.success)
				throw new Error(`Nile refused the transfer: ${answer}`);
			return JSON.stringify({ txid: built.transaction.txID });
		},
	};
};
