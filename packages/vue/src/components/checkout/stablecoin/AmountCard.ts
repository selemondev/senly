import { type NetworkLogo, splitTokenAmount } from "@senly/billing-core";
import { defineComponent, h } from "vue";

import { LogoMark } from "../NetworkLogos";

interface AmountCardProps {
	amount: string;
	asset: string;
	assetLogo?: NetworkLogo | null;
	fiat: string;
	countdown?: string | null;
	countdownLabel: string;
	paused?: boolean;
}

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

export default defineComponent(
	(props: AmountCardProps) => {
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
				props.countdown != null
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
	{
		name: "AmountCard",
		props: [
			"amount",
			"asset",
			"assetLogo",
			"fiat",
			"countdown",
			"countdownLabel",
			"paused",
		],
	},
);
