import type { FunctionalComponent } from "vue";
import { h } from "vue";

import RenderNode from "../../internal/RenderNode";
import type { CheckoutNetwork } from "./types";

export interface NetworkOptionProps {
	network: CheckoutNetwork;
	/** BEM block the option's classes hang off, e.g. `senly-checkout`. */
	block: string;
}

const NetworkOption: FunctionalComponent<NetworkOptionProps> = ({
	network,
	block,
}) =>
	h("span", { class: `${block}__network` }, [
		network.logo
			? h(
					"span",
					{ class: `${block}__network-logo`, "aria-hidden": "true" },
					h(RenderNode, { node: network.logo }),
				)
			: null,
		h("span", { class: `${block}__network-label` }, network.label),
	]);

NetworkOption.props = ["network", "block"];

export default NetworkOption;
