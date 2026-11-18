import { DEFAULT_NETWORKS as NETWORK_OPTIONS } from "@senly/billing-core";

import type { CheckoutNetwork } from "../checkout";
import { MpesaLogo } from "../network-logos";

const LOGOS = {
	mpesa: <MpesaLogo />,
};

export const DEFAULT_NETWORKS: CheckoutNetwork[] = NETWORK_OPTIONS.map(
	(network) => ({ ...network, logo: LOGOS[network.id] }),
);
