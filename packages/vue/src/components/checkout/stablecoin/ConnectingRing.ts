import {
	carryIcon,
	type IconRect,
	type NetworkLogo,
} from "@senly/billing-core";
import type { PropType } from "vue";
import { defineComponent, h, onBeforeUnmount, onMounted, ref } from "vue";

import { WalletIcon } from "./WalletRow";

export default defineComponent({
	name: "ConnectingRing",
	props: {
		icon: { type: String as PropType<string | null>, default: null },
		name: { type: String, required: true },
		logo: { type: Object as PropType<NetworkLogo | null>, default: null },
		from: { type: Object as PropType<IconRect | null>, default: null },
	},
	setup(props) {
		const iconRef = ref<HTMLSpanElement | null>(null);
		const carried = props.from;
		let animation: Animation | null = null;
		onMounted(() => {
			if (iconRef.value) animation = carryIcon(iconRef.value, carried);
		});
		onBeforeUnmount(() => animation?.cancel());
		return () =>
			h("div", { class: "senly-checkout__connecting", "aria-hidden": "true" }, [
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
							icon: props.icon,
							name: props.name,
							logo: props.logo,
						}),
					],
				),
			]);
	},
});
