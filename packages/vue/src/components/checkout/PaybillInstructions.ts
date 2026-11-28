import {
	CHECKOUT_DEFAULTS,
	checkoutPaybillAmount,
	fill,
	formatCheckoutAmount,
	formatCountdown,
	type PayWithReferenceView,
} from "@senly/billing-core";
import type { PropType } from "vue";
import { computed, defineComponent, h, onBeforeUnmount, ref, watch } from "vue";

import CopyButton from "./stablecoin/CopyButton";

export default defineComponent({
	name: "PaybillInstructions",
	props: {
		// SAFETY: Checkout passes the parsed PayWithReferenceView from the client snapshot; PropType only narrows Vue's Object runtime check.
		view: { type: Object as PropType<PayWithReferenceView>, required: true },
	},
	emits: ["switchToPrompt"],
	setup(props, { emit }) {
		const C = CHECKOUT_DEFAULTS;
		const now = ref(Date.now());
		const skew = computed(() => Date.parse(props.view.serverTime) - Date.now());
		let timer: ReturnType<typeof setInterval> | undefined;
		watch(
			() => props.view,
			() => {
				clearInterval(timer);
				now.value = Date.now();
				if (typeof window === "undefined") return;
				timer = setInterval(() => {
					now.value = Date.now();
				}, 1000);
			},
			{ immediate: true },
		);
		onBeforeUnmount(() => clearInterval(timer));
		return () => {
			const view = props.view;
			const amount = formatCheckoutAmount(view.amount, view.currency);
			const countdown = formatCountdown(
				Date.parse(view.expiresAt) - (now.value + skew.value),
			);
			const rows = [
				{
					label: C.paybillNumberLabel,
					value: view.account,
					copy: view.account,
					name: C.copyPaybillNumberName,
					copied: C.paybillNumberCopiedMessage,
				},
				{
					label: C.accountNumberLabel,
					value: view.reference,
					copy: view.reference,
					name: C.copyAccountNumberName,
					copied: C.accountNumberCopiedMessage,
				},
				{
					label: C.amountLabel,
					value: amount,
					copy: checkoutPaybillAmount(view.amount, view.currency),
					name: C.copyAmountName,
					copied: C.amountCopiedMessage,
				},
			];
			return h("div", { class: "senly-checkout__paybill" }, [
				h("div", { class: "senly-checkout__paybill-head" }, [
					h(
						"p",
						{ class: "senly-checkout__paybill-title" },
						fill(C.paybillTitle, { amount }),
					),
					h(
						"p",
						{
							class: "senly-checkout__pill senly-checkout__paybill-countdown",
						},
						fill(C.paybillValidFor, { time: countdown }),
					),
				]),
				h(
					"dl",
					{ class: "senly-checkout__stablecoin-rows" },
					rows.map((row) =>
						h(
							"div",
							{ key: row.label, class: "senly-checkout__stablecoin-row" },
							[
								h("dt", row.label),
								h("dd", [
									h(
										"span",
										{
											class: "senly-checkout__stablecoin-value",
											translate: "no",
										},
										row.value,
									),
									h(CopyButton, {
										value: row.copy,
										label: C.copyLabel,
										copiedLabel: row.copied,
										accessibleName: row.name,
										variant: "icon",
									}),
								]),
							],
						),
					),
				),
				h(
					"p",
					{ class: "senly-checkout__stablecoin-note" },
					C.paybillExactAmountNote,
				),
				h(
					"button",
					{
						type: "button",
						class: "senly-checkout__stablecoin-secondary",
						onClick: () => emit("switchToPrompt"),
					},
					C.usePhonePromptLabel,
				),
			]);
		};
	},
});
