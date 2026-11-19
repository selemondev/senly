import { splitAddress } from "@senly/billing-core";
import { defineComponent, h } from "vue";

export default defineComponent({
	name: "AddressText",
	props: {
		address: { type: String, required: true },
		short: { type: Boolean, default: false },
	},
	setup(props) {
		return () => {
			const { start, middle, end } = splitAddress(props.address);
			return h(
				"span",
				{
					class: "senly-checkout__address",
					"data-short": props.short ? "" : undefined,
					title: props.short ? props.address : undefined,
					translate: "no",
				},
				[
					h("span", { class: "senly-checkout__address-edge" }, start),
					h(
						"span",
						{ class: "senly-checkout__address-middle" },
						props.short && middle ? "…" : middle,
					),
					h("span", { class: "senly-checkout__address-edge" }, end),
				],
			);
		};
	},
});
