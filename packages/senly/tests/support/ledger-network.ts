import { Currency } from "@senly/shared";

import type { LedgerNetwork } from "@/core/ledger";

export const MPESA_NETWORK: LedgerNetwork = {
	provider: "DARAJA",
	name: "M-PESA",
};

export const KES_MPESA = { currency: Currency.KES, network: MPESA_NETWORK };

export const KES_DARAJA = { currency: Currency.KES, provider: "DARAJA" };
