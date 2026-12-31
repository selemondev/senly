import { decodeFixedBase58 } from "../primitives/base58";

export const SOLANA_LOCAL_NETWORK_ID = "solana:localnet" as const;
export const SOLANA_LOCAL_NETWORK_SLUG = "solana_local" as const;
export const SOLANA_LOCAL_SOURCE = "senly dev" as const;
export const SOLANA_TOKEN_PROGRAM_ADDRESS =
	"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" as const;

export const SOLANA_LOCAL_USDC_MINT =
	"28uccjZrkQVrJuSzd2y1AXo2QBwtDfTe3x7iNtsyzuHQ" as const;
export const SOLANA_LOCAL_MINT_AUTHORITY =
	"Hg3b4mJDukLvhYP67xfmzUHyxgJgn4WKdJdD75TuHXKh" as const;
export const SOLANA_LOCAL_MINT_AUTHORITY_SECRET =
	"7209bb6d3fe6be98998ec855b55ae1f75b2d9d4bab20222986495351c6e76386" as const;
export const SOLANA_LOCAL_MINT_DECIMALS = 6;

const MINT_ACCOUNT_BYTES = 82;
const MINT_RENT_EXEMPT_LAMPORTS = 1_461_600;

export interface SolanaAccountFile {
	readonly pubkey: string;
	readonly account: {
		readonly lamports: number;
		readonly data: readonly [string, "base64"];
		readonly owner: string;
		readonly executable: false;
		readonly rentEpoch: 0;
		readonly space: number;
	};
}

const addressBytes = (address: string): Uint8Array => {
	const bytes = decodeFixedBase58(address, 32);
	if (bytes === null) {
		throw new Error("Expected a 32-byte Solana address.");
	}
	return bytes;
};

export const solanaMintAccountFile = (
	input: {
		readonly mint?: string;
		readonly authority?: string;
		readonly decimals?: number;
	} = {},
): SolanaAccountFile => {
	const mint = input.mint ?? SOLANA_LOCAL_USDC_MINT;
	const authority = addressBytes(
		input.authority ?? SOLANA_LOCAL_MINT_AUTHORITY,
	);
	const data = new Uint8Array(MINT_ACCOUNT_BYTES);
	const view = new DataView(data.buffer);
	view.setUint32(0, 1, true);
	data.set(authority, 4);
	view.setBigUint64(36, 0n, true);
	data[44] = input.decimals ?? SOLANA_LOCAL_MINT_DECIMALS;
	data[45] = 1;
	view.setUint32(46, 1, true);
	data.set(authority, 50);
	return {
		pubkey: mint,
		account: {
			lamports: MINT_RENT_EXEMPT_LAMPORTS,
			data: [Buffer.from(data).toString("base64"), "base64"],
			owner: SOLANA_TOKEN_PROGRAM_ADDRESS,
			executable: false,
			rentEpoch: 0,
			space: MINT_ACCOUNT_BYTES,
		},
	};
};
