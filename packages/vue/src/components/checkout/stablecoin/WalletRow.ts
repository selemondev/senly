import {
	type IconRect,
	walletMark,
	type NetworkLogo,
	walletAccent,
	walletIcon,
} from "@senly/billing-core";
import type { PropType } from "vue";
import { computed, defineComponent, h, ref, watch } from "vue";

import { LogoMark } from "../NetworkLogos";

export function useWalletAccent(props: {
	name: string;
	icon?: string | null;
	logo?: NetworkLogo | null;
}) {
	const mark = computed(() =>
		walletMark(props.name, props.icon ?? null, props.logo),
	);
	const sampled = ref<{ source: string; accent: string | null } | null>(null);
	watch(
		() => mark.value.source,
		(source, _previous, onCleanup) => {
			if (!source) return;
			let live = true;
			onCleanup(() => {
				live = false;
			});
			walletAccent(source).then((accent) => {
				if (live) sampled.value = { source, accent };
			});
		},
		{ immediate: true },
	);
	return computed(() => {
		const { source, accent: solid } = mark.value;
		const accent = source
			? sampled.value?.source === source
				? sampled.value.accent
				: null
			: solid;
		return accent ? { "--senly-wallet-accent": accent } : undefined;
	});
}

export const WalletIcon = defineComponent({
	name: "WalletIcon",
	props: {
		icon: {
			// SAFETY: Vue checks the runtime String type; null is the declared default when a wallet has no icon.
			type: String as PropType<string | null>,
			default: null,
		},
		name: { type: String, required: true },
		logo: {
			// SAFETY: Vue checks the runtime Object type; callers pass a typed NetworkLogo or null.
			type: Object as PropType<NetworkLogo | null>,
			default: null,
		},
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
		icon: {
			// SAFETY: Vue checks the runtime String type; null is the declared default when a wallet has no icon.
			type: String as PropType<string | null>,
			default: null,
		},
		logo: {
			// SAFETY: Vue checks the runtime Object type; callers pass a typed NetworkLogo or null.
			type: Object as PropType<NetworkLogo | null>,
			default: null,
		},
		detail: { type: String, default: undefined },
		detailWarning: { type: Boolean, default: false },
		accessibleName: { type: String, required: true },
		href: { type: String, default: undefined },
		onSelect: {
			// SAFETY: Vue checks the runtime Function type; callers pass an optional selection callback.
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
		const style = useWalletAccent(props);
		return () => {
			const content = [
				h("span", { class: "senly-checkout__wallet-row-text" }, [
					h("span", { class: "senly-checkout__wallet-row-name" }, props.name),
					props.detail
						? h(
								"span",
								{
									class: "senly-checkout__wallet-row-detail",
									"data-tone": props.detailWarning ? "warning" : undefined,
								},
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
						style: style.value,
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
					style: style.value,
					disabled: props.disabled,
					onClick,
				},
				content,
			);
		};
	},
});
