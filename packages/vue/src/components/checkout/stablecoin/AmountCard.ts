import { type NetworkLogo, splitTokenAmount } from "@senly/billing-core";
import type { PropType } from "vue";
import { defineComponent, h } from "vue";

import { LogoMark } from "../NetworkLogos";

function tokenAmount(amount: string, asset: string) {
	const { lead, extra } = splitTokenAmount(amount);
	return [
		lead,
		extra
			? h("span", { class: "senly-checkout__amount-card-extra" }, extra)
			: null,
		` ${asset}`,
	];
}

export default defineComponent({
	name: "AmountCard",
	props: {
		amount: { type: String, required: true },
		asset: { type: String, required: true },
		assetLogo: { type: Object as PropType<NetworkLogo | null>, default: null },
		fiat: { type: String, required: true },
		countdown: { type: String as PropType<string | null>, default: null },
		countdownLabel: { type: String, required: true },
		paused: { type: Boolean, default: false },
	},
	setup(props) {
		return () =>
			h("div", { class: "senly-checkout__amount-card" }, [
				h(
					"p",
					{ class: "senly-checkout__amount-card-token", translate: "no" },
					[
						props.assetLogo
							? h(LogoMark, {
									class: "senly-checkout__amount-card-logo",
									logo: props.assetLogo,
								})
							: null,
						h(
							"span",
							{ class: "senly-checkout__amount-card-value" },
							tokenAmount(props.amount, props.asset),
						),
					],
				),
				h("p", { class: "senly-checkout__amount-card-fiat" }, props.fiat),
				props.countdown !== null
					? h(
							"p",
							{
								class:
									"senly-checkout__pill senly-checkout__amount-card-countdown",
								"data-paused": props.paused ? "" : undefined,
							},
							props.countdownLabel,
						)
					: null,
			]);
	},
});
