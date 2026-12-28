import { evm } from "@senlys/provider/evm";
import { solana } from "@senlys/provider/solana";
import { tron } from "@senlys/provider/tron";

export const providers = { evm: evm(), solana: solana(), tron: tron() };
