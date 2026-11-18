import {
	type IconRect,
	type NetworkLogo,
	walletIcon,
} from "@senly/billing-core";
import type { PropType } from "vue";
import { defineComponent, h } from "vue";

import { LogoMark } from "../NetworkLogos";

export const WalletIcon = defineComponent({
	name: "WalletIcon",
	props: {
		icon: { type: String as PropType<string | null>, default: null },
		name: { type: String, required: true },
		logo: { type: Object as PropType<NetworkLogo | null>, default: null },
	},
	setup(props) {
		return () => {
			const source = walletIcon(props.icon);
			if (source)
				return h("img", {
					class: "senly-checkout__wallet-icon",
					src: source,
					alt: "",
					width: 32,
					height: 32,
					draggable: "false",
				});
			if (props.logo)
				return h(
					"span",
					{ class: "senly-checkout__wallet-icon", "aria-hidden": "true" },
					[h(LogoMark, { logo: props.logo })],
				);
			return h(
				"span",
				{
					class: "senly-checkout__wallet-icon senly-checkout__wallet-initial",
					"aria-hidden": "true",
				},
				props.name.trim().charAt(0).toUpperCase(),
			);
		};
	},
});

export const WalletRow = defineComponent({
	name: "WalletRow",
	props: {
		name: { type: String, required: true },
		icon: { type: String as PropType<string | null>, default: null },
		logo: { type: Object as PropType<NetworkLogo | null>, default: null },
		detail: { type: String, default: undefined },
		accessibleName: { type: String, required: true },
		href: { type: String, default: undefined },
		onSelect: {
			type: Function as PropType<(iconRect: IconRect | null) => void>,
			default: undefined,
		},
		disabled: { type: Boolean, default: false },
	},
	setup(props) {
		const select = (event: MouseEvent) => {
			const target = event.currentTarget;
			props.onSelect?.(
				target instanceof Element
					? (target
							.querySelector(".senly-checkout__wallet-icon")
							?.getBoundingClientRect() ?? null)
					: null,
			);
		};
		return () => {
			const content = [
				h("span", { class: "senly-checkout__wallet-row-text" }, [
					h("span", { class: "senly-checkout__wallet-row-name" }, props.name),
					props.detail
						? h(
								"span",
								{ class: "senly-checkout__wallet-row-detail" },
								props.detail,
							)
						: null,
				]),
				h(WalletIcon, { icon: props.icon, name: props.name, logo: props.logo }),
			];
			const onClick = props.onSelect ? select : undefined;
			if (props.href !== undefined && !props.disabled)
				return h(
					"a",
					{
						class: "senly-checkout__wallet-row",
						href: props.href,
						"aria-label": props.accessibleName,
						onClick,
					},
					content,
				);
			return h(
				"button",
				{
					type: "button",
					class: "senly-checkout__wallet-row",
					"aria-label": props.accessibleName,
					disabled: props.disabled,
					onClick,
				},
				content,
			);
		};
	},
});
