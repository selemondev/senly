import {
	carryIcon,
	type IconRect,
	type NetworkLogo,
} from "@senly/billing-core";
import { defineComponent, h, onBeforeUnmount, onMounted, ref } from "vue";

import { useWalletAccent, WalletIcon } from "./WalletRow";

interface ConnectingRingProps {
	icon?: string | null;
	name: string;
	logo?: NetworkLogo | null;
	from?: IconRect | null;
}

export default defineComponent(
	(props: ConnectingRingProps) => {
		const style = useWalletAccent(props);
		const iconRef = ref<HTMLSpanElement | null>(null);
		const carried = props.from ?? null;
		let animation: Animation | null = null;
		onMounted(() => {
			if (iconRef.value) animation = carryIcon(iconRef.value, carried);
		});
		onBeforeUnmount(() => animation?.cancel());
		return () =>
			h(
				"div",
				{
					class: "senly-checkout__connecting",
					style: style.value,
					"aria-hidden": "true",
				},
				[
					h(
						"svg",
						{
							class: "senly-checkout__connecting-ring",
							viewBox: "0 0 88 88",
							fill: "none",
							focusable: "false",
						},
						[
							h("circle", {
								class: "senly-checkout__connecting-track",
								cx: "44",
								cy: "44",
								r: "42",
								"stroke-width": "2.5",
							}),
							h("circle", {
								class: "senly-checkout__connecting-arc",
								cx: "44",
								cy: "44",
								r: "42",
								"stroke-width": "2.5",
								"stroke-linecap": "round",
								pathLength: "100",
								"stroke-dasharray": "22 78",
							}),
						],
					),
					h(
						"span",
						{
							ref: iconRef,
							class: "senly-checkout__connecting-icon",
							"data-carried": props.from ? "" : undefined,
						},
						[
							h(WalletIcon, {
								icon: props.icon ?? null,
								name: props.name,
								logo: props.logo ?? null,
							}),
						],
					),
				],
			);
	},
	{
		name: "ConnectingRing",
		props: ["icon", "name", "logo", "from"],
	},
);
