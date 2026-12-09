import {
	DEFAULT_NETWORKS as NETWORK_OPTIONS,
	type DefaultNetworkId,
	MPESA_LOGO,
	type NetworkLogo,
	scopeNetworkLogo,
} from "@senly/billing-core";
import type { Component } from "vue";
import { defineComponent, h, useId, type VNode } from "vue";

import type { CheckoutNetwork } from "./types";

function logoChildren(logo: NetworkLogo): VNode[] {
	const gradients = logo.gradients?.length
		? [
				h(
					"defs",
					logo.gradients.map((gradient) =>
						h(
							"linearGradient",
							{
								key: gradient.id,
								id: gradient.id,
								x1: gradient.x1,
								y1: gradient.y1,
								x2: gradient.x2,
								y2: gradient.y2,
								gradientUnits: "userSpaceOnUse",
							},
							gradient.stops.map((stop) =>
								h("stop", {
									key: stop.offset,
									offset: stop.offset,
									"stop-color": stop.color,
								}),
							),
						),
					),
				),
			]
		: [];
	return [
		...gradients,
		...logo.paths.map((path, index) =>
			h("path", {
				key: index,
				d: path.d,
				fill: path.fill,
				"fill-rule": path.fillRule,
				stroke: path.stroke,
				"stroke-width": path.strokeWidth,
			}),
		),
	];
}

interface LogoMarkProps {
	logo: NetworkLogo;
	size?: number;
}

export const LogoMark = defineComponent(
	(props: LogoMarkProps, { attrs }) => {
		const id = useId();
		return () => {
			const scoped = scopeNetworkLogo(props.logo, id);
			return h(
				"svg",
				{
					"aria-hidden": "true",
					focusable: "false",
					viewBox: scoped.viewBox,
					width: props.size,
					height: props.size,
					...attrs,
				},
				logoChildren(scoped),
			);
		};
	},
	{
		name: "LogoMark",
		inheritAttrs: false,
		props: ["logo", "size"],
	},
);

function logoComponent(logo: NetworkLogo): Component {
	return defineComponent({
		inheritAttrs: false,
		setup(_, { attrs }) {
			const id = useId();
			return () => {
				const scoped = scopeNetworkLogo(logo, id);
				return h(
					"svg",
					{ "aria-hidden": "true", viewBox: scoped.viewBox, ...attrs },
					logoChildren(scoped),
				);
			};
		},
	});
}

export const MpesaLogo = logoComponent(MPESA_LOGO);

export const NETWORK_LOGO_COMPONENTS: Record<DefaultNetworkId, Component> = {
	mpesa: MpesaLogo,
};

export function defaultNetworks(): CheckoutNetwork[] {
	return NETWORK_OPTIONS.map((network) => ({
		...network,
		logo: h(NETWORK_LOGO_COMPONENTS[network.id]),
	}));
}
