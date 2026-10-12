import type { DefaultNetworkId } from "@senly/billing-core";
import type { Component } from "svelte";
import type { SVGAttributes } from "svelte/elements";

import AirtelMoneyLogo from "./AirtelMoneyLogo.svelte";
import MpesaLogo from "./MpesaLogo.svelte";

export const NETWORK_LOGO_COMPONENTS: Record<
	DefaultNetworkId,
	Component<SVGAttributes<SVGSVGElement>>
> = {
	"airtel-money": AirtelMoneyLogo,
	mpesa: MpesaLogo,
};
