import {
	AIRTEL_MONEY_LOGO,
	DEFAULT_NETWORKS as NETWORK_OPTIONS,
	type DefaultNetworkId,
	MPESA_LOGO,
	type NetworkLogo,
} from "@senly/billing-core";
import type { FunctionalComponent, SVGAttributes } from "vue";
import { h } from "vue";

import type { CheckoutNetwork } from "./types";

function logoComponent(logo: NetworkLogo): FunctionalComponent<SVGAttributes> {
	const component: FunctionalComponent<SVGAttributes> = (_, { attrs }) =>
		h(
			"svg",
			{ "aria-hidden": "true", viewBox: logo.viewBox, ...attrs },
			logo.paths.map((path) =>
				h("path", {
					key: path.d,
					d: path.d,
					fill: path.fill,
					"fill-rule": path.fillRule,
					stroke: path.stroke,
					"stroke-width": path.strokeWidth,
				}),
			),
		);
	component.inheritAttrs = false;
	return component;
}

export const MpesaLogo = logoComponent(MPESA_LOGO);

export const AirtelMoneyLogo = logoComponent(AIRTEL_MONEY_LOGO);

export const NETWORK_LOGO_COMPONENTS: Record<
	DefaultNetworkId,
	FunctionalComponent<SVGAttributes>
> = {
	"airtel-money": AirtelMoneyLogo,
	mpesa: MpesaLogo,
};

/** Fresh logo vnodes per call, so no module-level vnode gets mounted and shared across apps. */
export function defaultNetworks(): CheckoutNetwork[] {
	return NETWORK_OPTIONS.map((network) => ({
		...network,
		logo: h(NETWORK_LOGO_COMPONENTS[network.id]),
	}));
}
