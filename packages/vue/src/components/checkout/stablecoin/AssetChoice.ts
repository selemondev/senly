import {
	type NetworkLogo,
	type ReservationPhase,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	type StablecoinNetworkOption,
	stablecoinAssetColor,
	stablecoinAssetLogo,
	stablecoinNetworkColor,
	stablecoinNetworkLogo,
	stablecoinFeeNote,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import type { VNodeChild } from "vue";
import { defineComponent, h, ref } from "vue";

import { LogoMark } from "../NetworkLogos";
import { tintStyle } from "./tint";

interface AssetChoiceProps {
	reservation: ReservationPhase;
	id: string;
	networks: readonly StablecoinNetworkOption[];
	note?: VNodeChild;
	onContinue: (choice: { network: string; asset: string }) => void;
}

export default defineComponent(
	(props: AssetChoiceProps) => {
		const tokensOf = () => [
			...new Set(
				props.networks.flatMap((entry) =>
					entry.assets.map((item) => item.symbol),
				),
			),
		];
		const offeredFor = (symbol: string) =>
			props.networks.filter((entry) =>
				entry.assets.some((item) => item.symbol === symbol),
			);
		const token = ref(tokensOf()[0] ?? "");
		const networkId = ref(offeredFor(token.value)[0]?.id ?? "");
		const choice = (
			key: string,
			name: string,
			label: string,
			selected: boolean,
			color: string | null,
			logo: NetworkLogo | null,
			onChange: () => void,
		) =>
			h(
				"label",
				{
					key,
					class: "senly-checkout__stablecoin-choice",
					"data-selected": selected ? "" : undefined,
					style: tintStyle(color),
				},
				[
					h("input", {
						type: "radio",
						class: "senly-checkout__stablecoin-choice-radio",
						name,
						value: key,
						checked: selected,
						onChange,
					}),
					logo
						? h("span", { class: "senly-checkout__stablecoin-choice-logo" }, [
								h(LogoMark, { logo, size: 20 }),
							])
						: null,
					h(
						"span",
						{ class: "senly-checkout__stablecoin-choice-label", title: label },
						label,
					),
				],
			);
		return () => {
			const tokens = tokensOf();
			const offered = offeredFor(token.value);
			const chosen =
				offered.find((entry) => entry.id === networkId.value) ?? offered[0];
			return [
				h(
					"fieldset",
					{
						disabled: props.reservation !== null,
						class: "senly-checkout__stablecoin-fieldset",
					},
					[
						h("legend", { class: "senly-checkout__label" }, C.tokenLabel),
						h(
							"div",
							{ class: "senly-checkout__stablecoin-choices" },
							tokens.map((symbol) =>
								choice(
									symbol,
									`${props.id}-token`,
									symbol,
									symbol === token.value,
									stablecoinAssetColor(symbol),
									stablecoinAssetLogo(symbol),
									() => {
										token.value = symbol;
									},
								),
							),
						),
					],
				),
				h(
					"fieldset",
					{
						disabled: props.reservation !== null,
						class: "senly-checkout__stablecoin-fieldset",
					},
					[
						h("legend", { class: "senly-checkout__label" }, C.networkLabel),
						h(
							"div",
							{ class: "senly-checkout__stablecoin-choices" },
							offered.map((entry) =>
								choice(
									entry.id,
									`${props.id}-network`,
									entry.name,
									entry.id === chosen?.id,
									stablecoinNetworkColor(entry.id),
									stablecoinNetworkLogo(entry.id),
									() => {
										networkId.value = entry.id;
									},
								),
							),
						),
					],
				),
				chosen
					? h(
							"p",
							{ class: "senly-checkout__stablecoin-fee" },
							stablecoinFeeNote(chosen, token.value),
						)
					: null,
				props.note ?? null,
				h("div", { class: "senly-checkout__stablecoin-actions" }, [
					h(
						Button,
						{
							class:
								"senly-checkout__stablecoin-primary senly-checkout__reserve",
							disabled: !chosen || props.reservation !== null,
							focusableWhenDisabled: props.reservation !== null,
							pending: props.reservation === "pending",
							onClick: () => {
								if (chosen)
									props.onContinue({ network: chosen.id, asset: token.value });
							},
						},
						() =>
							props.reservation === "pending"
								? C.reservingLabel
								: C.continueLabel,
					),
				]),
			];
		};
	},
	{
		name: "AssetChoice",
		props: ["reservation", "id", "networks", "note", "onContinue"],
	},
);
