import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";

import {
	findAssociatedTokenPda,
	getCreateAssociatedTokenIdempotentInstructionAsync,
	getFreezeAccountInstruction,
	getMintEncoder,
	getMintToCheckedInstruction,
	getTransferCheckedInstruction,
	TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
	AccountRole,
	type Address,
	airdropFactory,
	assertIsTransactionWithBlockhashLifetime,
	appendTransactionMessageInstructions,
	createSolanaRpc,
	createSolanaRpcSubscriptions,
	createTransactionMessage,
	generateKeyPairSigner,
	getBase64EncodedWireTransaction,
	getSignatureFromTransaction,
	type Instruction,
	type KeyPairSigner,
	lamports,
	pipe,
	sendAndConfirmTransactionFactory,
	setTransactionMessageFeePayerSigner,
	setTransactionMessageLifetimeUsingBlockhash,
	signTransactionMessageWithSigners,
	signature as toSignature,
	some,
} from "@solana/kit";

const AGAVE_BIN = join(
	homedir(),
	".local/share/solana/install/active_release/bin/solana-test-validator",
);

const validatorBinary = (): string | null => {
	const onPath = spawnSync("solana-test-validator", ["--version"]);
	if (onPath.status === 0) return "solana-test-validator";
	return existsSync(AGAVE_BIN) ? AGAVE_BIN : null;
};

export const solanaValidatorUnavailableReason = (): string | null =>
	validatorBinary() === null ? "solana-test-validator is not installed" : null;

const sleep = (ms: number): Promise<void> => setTimeout(ms);

export interface SolanaValidatorHarness {
	readonly rpcUrl: string;
	readonly genesisHash: string;
	readonly mint: Address;
	readonly secondMint: Address;
	readonly sender: KeyPairSigner;
	readonly merchant: Address;
	associatedAccount(owner: Address, mint?: Address): Promise<Address>;
	fund(owner: Address, amount: bigint, mint?: Address): Promise<string>;
	transfer(input: {
		readonly to: Address;
		readonly amount: bigint;
		readonly reference?: Address;
		readonly from?: KeyPairSigner;
		readonly mint?: Address;
	}): Promise<string>;
	transferMints(input: {
		readonly to: Address;
		readonly amounts: readonly {
			readonly mint: Address;
			readonly amount: bigint;
		}[];
	}): Promise<string>;
	failingTransfer(input: { readonly to: Address }): Promise<string>;
	freeze(owner: Address): Promise<string>;
	newWallet(): Promise<KeyPairSigner>;
	finalizedSlot(): Promise<bigint>;
	waitFinalized(signature: string): Promise<void>;
	teardown(): Promise<void>;
}

export const createSolanaValidatorHarness =
	async (): Promise<SolanaValidatorHarness> => {
		const binary = validatorBinary();
		if (binary === null) throw new Error("solana-test-validator is missing");
		const authority = await generateKeyPairSigner();
		const mintAddress = (await generateKeyPairSigner()).address;
		const secondMint = (await generateKeyPairSigner()).address;
		const dir = await mkdtemp(join(tmpdir(), "senly-solana-validator-"));
		const mintData = getMintEncoder().encode({
			mintAuthority: some(authority.address),
			supply: 0n,
			decimals: 6,
			isInitialized: true,
			freezeAuthority: some(authority.address),
		});
		const accountArgs: string[] = [];
		for (const mint of [mintAddress, secondMint]) {
			const mintFile = join(dir, `${mint}.json`);
			await writeFile(
				mintFile,
				JSON.stringify({
					pubkey: mint,
					account: {
						lamports: 1_461_600,
						data: [Buffer.from(mintData).toString("base64"), "base64"],
						owner: TOKEN_PROGRAM_ADDRESS,
						executable: false,
						rentEpoch: 0,
						space: mintData.length,
					},
				}),
			);
			accountArgs.push("--account", mint, mintFile);
		}
		const rpcPort = 20_000 + Math.floor(Math.random() * 20_000);
		const child: ChildProcess = spawn(
			binary,
			[
				"--reset",
				"--quiet",
				"--ledger",
				join(dir, "ledger"),
				"--bind-address",
				"127.0.0.1",
				"--rpc-port",
				String(rpcPort),
				"--faucet-port",
				String(rpcPort + 2),
				"--gossip-port",
				String(rpcPort + 3),
				"--dynamic-port-range",
				`${rpcPort + 4}-${rpcPort + 40}`,
				...accountArgs,
			],
			{ stdio: "ignore" },
		);
		const rpcUrl = `http://127.0.0.1:${rpcPort}`;
		const rpc = createSolanaRpc(rpcUrl);
		const rpcSubscriptions = createSolanaRpcSubscriptions(
			`ws://127.0.0.1:${rpcPort + 1}`,
		);

		const teardown = async () => {
			child.kill("SIGKILL");
			await rm(dir, { recursive: true, force: true });
		};

		let ready = false;
		for (let attempt = 0; attempt < 240 && !ready; attempt += 1) {
			ready = await rpc
				.getHealth()
				.send()
				.then(
					(health) => health === "ok",
					() => false,
				);
			if (!ready) await sleep(500);
		}
		if (!ready) {
			await teardown();
			throw new Error("solana-test-validator did not start");
		}

		const airdrop = airdropFactory({ rpc, rpcSubscriptions });
		const sendAndConfirm = sendAndConfirmTransactionFactory({
			rpc,
			rpcSubscriptions,
		});

		const signAll = async (
			payer: KeyPairSigner,
			instructions: readonly Instruction[],
		) => {
			const { value: blockhash } = await rpc
				.getLatestBlockhash({ commitment: "confirmed" })
				.send();
			const message = pipe(
				createTransactionMessage({ version: 0 }),
				(m) => setTransactionMessageFeePayerSigner(payer, m),
				(m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
				(m) => appendTransactionMessageInstructions(instructions, m),
			);
			return signTransactionMessageWithSigners(message);
		};

		const send = async (
			payer: KeyPairSigner,
			instructions: readonly Instruction[],
		): Promise<string> => {
			const signed = await signAll(payer, instructions);
			assertIsTransactionWithBlockhashLifetime(signed);
			await sendAndConfirm(signed, { commitment: "confirmed" });
			return getSignatureFromTransaction(signed);
		};

		const associatedAccount = async (
			owner: Address,
			mint: Address = mintAddress,
		): Promise<Address> =>
			(
				await findAssociatedTokenPda({
					owner,
					mint,
					tokenProgram: TOKEN_PROGRAM_ADDRESS,
				})
			)[0];

		const newWallet = async () => {
			const wallet = await generateKeyPairSigner();
			await airdrop({
				recipientAddress: wallet.address,
				lamports: lamports(5_000_000_000n),
				commitment: "confirmed",
			});
			return wallet;
		};

		for (let attempt = 0; ; attempt += 1) {
			try {
				await airdrop({
					recipientAddress: authority.address,
					lamports: lamports(10_000_000_000n),
					commitment: "confirmed",
				});
				break;
			} catch (error) {
				if (attempt >= 20) {
					await teardown();
					throw error;
				}
				await sleep(500);
			}
		}

		const createAccount = async (owner: Address, mint: Address = mintAddress) =>
			getCreateAssociatedTokenIdempotentInstructionAsync({
				payer: authority,
				owner,
				mint,
			});

		const fund = async (
			owner: Address,
			amount: bigint,
			mint: Address = mintAddress,
		) =>
			send(authority, [
				await createAccount(owner, mint),
				getMintToCheckedInstruction({
					mint,
					token: await associatedAccount(owner, mint),
					mintAuthority: authority,
					amount,
					decimals: 6,
				}),
			]);

		const sender = await newWallet();
		const merchant = (await generateKeyPairSigner()).address;
		await fund(sender.address, 1_000_000_000n);
		await fund(sender.address, 1_000_000_000n, secondMint);
		await send(authority, [
			await createAccount(merchant),
			await createAccount(merchant, secondMint),
		]);

		const transferInstruction = async (input: {
			readonly from: KeyPairSigner;
			readonly to: Address;
			readonly amount: bigint;
			readonly reference?: Address;
			readonly mint?: Address;
		}): Promise<Instruction> => {
			const mint = input.mint ?? mintAddress;
			const instruction = getTransferCheckedInstruction({
				source: await associatedAccount(input.from.address, mint),
				mint,
				destination: await associatedAccount(input.to, mint),
				authority: input.from,
				amount: input.amount,
				decimals: 6,
			});
			if (input.reference === undefined) return instruction;
			return {
				...instruction,
				accounts: [
					...instruction.accounts,
					{ address: input.reference, role: AccountRole.READONLY },
				],
			};
		};

		const finalizedSlot = async () =>
			rpc.getSlot({ commitment: "finalized" }).send();

		return {
			rpcUrl,
			genesisHash: await rpc.getGenesisHash().send(),
			mint: mintAddress,
			secondMint,
			sender,
			merchant,
			associatedAccount,
			fund,
			newWallet,
			transfer: async (input) => {
				const from = input.from ?? sender;
				return send(from, [
					await createAccount(input.to, input.mint),
					await transferInstruction({ ...input, from }),
				]);
			},
			transferMints: async ({ to, amounts }) => {
				const instructions: Instruction[] = [];
				for (const { mint, amount } of amounts) {
					instructions.push(
						await transferInstruction({ from: sender, to, amount, mint }),
					);
				}
				return send(sender, instructions);
			},
			failingTransfer: async ({ to }) => {
				const signed = await signAll(sender, [
					await transferInstruction({
						from: sender,
						to,
						amount: 10n ** 15n,
					}),
				]);
				const signature = await rpc
					.sendTransaction(getBase64EncodedWireTransaction(signed), {
						encoding: "base64",
						skipPreflight: true,
					})
					.send();
				for (let attempt = 0; attempt < 60; attempt += 1) {
					const { value } = await rpc.getSignatureStatuses([signature]).send();
					if (value[0]?.confirmationStatus) return signature;
					await sleep(250);
				}
				throw new Error("failing transfer never landed");
			},
			freeze: async (owner) =>
				send(authority, [
					getFreezeAccountInstruction({
						account: await associatedAccount(owner),
						mint: mintAddress,
						owner: authority,
					}),
				]),
			finalizedSlot,
			waitFinalized: async (signature) => {
				for (let attempt = 0; attempt < 240; attempt += 1) {
					const { value } = await rpc
						.getSignatureStatuses([toSignature(signature)])
						.send();
					if (value[0]?.confirmationStatus === "finalized") return;
					await sleep(250);
				}
				throw new Error(`${signature} did not finalize`);
			},
			teardown,
		};
	};
