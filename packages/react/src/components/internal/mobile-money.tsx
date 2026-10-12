import { DEFAULT_NETWORKS as NETWORK_OPTIONS } from "@senly/billing-core";

import type { CheckoutNetwork } from "../checkout";
import { AirtelMoneyLogo, MpesaLogo } from "../network-logos";

const LOGOS = {
	"airtel-money": <AirtelMoneyLogo />,
	mpesa: <MpesaLogo />,
};

export const DEFAULT_NETWORKS: CheckoutNetwork[] = NETWORK_OPTIONS.map(
	(network) => ({ ...network, logo: LOGOS[network.id] }),
);
