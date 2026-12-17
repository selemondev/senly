import {
	fill,
	type NetworkLogo,
	STABLECOIN_CHECKOUT_DEFAULTS as C,
	type StablecoinAttemptView,
} from "@senly/billing-core";
import type { PropType, VNodeChild } from "vue";
import { defineComponent, h, ref, watch } from "vue";

import { LogoMark } from "../NetworkLogos";
import AddressText from "./AddressText";
import CopyButton from "./CopyButton";
import { Note } from "./notes";
import QrCode from "./QrCode";

export default defineComponent({
	name: "SendStep",
	props: {
		id: { type: String, required: true },
		attempt: {
			// SAFETY: Vue checks the runtime Object type; callers pass a typed StablecoinAttemptView.
			type: Object as PropType<StablecoinAttemptView>,
			required: true,
		},
		amount: { type: String, required: true },
		asset: { type: String, required: true },
		networkName: { type: String, required: true },
		networkLogo: {
			// SAFETY: Vue checks the runtime Object type; callers pass a typed NetworkLogo or null.
			type: Object as PropType<NetworkLogo | null>,
			default: null,
		},
		paymentUriVerified: { type: Boolean, required: true },
		qrShown: { type: Boolean, required: true },
		feeNote: {
			// SAFETY: Vue checks the runtime String type; null is the declared default for families with no Send step fee line.
			type: String as PropType<string | null>,
			default: null,
		},
		amountCard: {
			// SAFETY: Vue checks the runtime VNodeChild constructor union; null is the declared default when omitted.
			type: [Object, Array, String, Number, Boolean] as PropType<VNodeChild>,
			default: null,
		},
		notes: {
			// SAFETY: Vue checks the runtime VNodeChild constructor union; null is the declared default when omitted.
			type: [Object, Array, String, Number, Boolean] as PropType<VNodeChild>,
			default: null,
		},
		onShowQr: {
			// SAFETY: Vue checks the runtime Function type; callers pass a typed zero-arg callback.
			type: Function as PropType<() => void>,
			required: true,
		},
		onReport: {
			// SAFETY: Vue checks the runtime Function type; callers pass a typed transaction-id callback.
			type: Function as PropType<(txId: string) => void>,
			required: true,
		},
	},
	setup(props) {
		const reporting = ref(false);
		const txId = ref("");
		const inputRef = ref<HTMLInputElement | null>(null);
		const toggleRef = ref<HTMLButtonElement | null>(null);
		let returnFocus = false;
		watch(
			reporting,
			(open) => {
				if (open) inputRef.value?.focus();
				else if (returnFocus) {
					returnFocus = false;
					toggleRef.value?.focus();
				}
			},
			{ flush: "post" },
		);
		const submit = () => {
			if (!txId.value.trim()) return;
			props.onReport(txId.value);
			txId.value = "";
			returnFocus = true;
			reporting.value = false;
		};
		return () => {
			const { attempt, amount, asset, networkName, networkLogo } = props;
			const inputId = `${props.id}-txid`;
			const qrValue =
				props.paymentUriVerified && attempt.paymentUri
					? attempt.paymentUri
					: attempt.address;
			return [
				props.amountCard,
				...(props.qrShown
					? [
							h(QrCode, {
								value: qrValue,
								mark: networkLogo,
								label: fill(C.sendQrName, { network: networkName }),
							}),
							h("p", { class: "senly-checkout__stablecoin-divider" }, [
								h("span", C.orLabel),
							]),
						]
					: [
							h("div", { class: "senly-checkout__stablecoin-actions" }, [
								h(
									"button",
									{
										type: "button",
										class: "senly-checkout__stablecoin-secondary",
										onClick: props.onShowQr,
									},
									C.payFromAnotherDeviceLabel,
								),
							]),
						]),
				h("dl", { class: "senly-checkout__stablecoin-rows" }, [
					h("div", { class: "senly-checkout__stablecoin-row" }, [
						h("dt", C.amountLabel),
						h("dd", [
							h(
								"span",
								{ class: "senly-checkout__stablecoin-value", translate: "no" },
								amount,
							),
							h(CopyButton, {
								value: amount,
								label: C.copyLabel,
								copiedLabel: C.amountCopiedMessage,
								accessibleName: C.copyAmountName,
								variant: "icon",
							}),
						]),
					]),
					h("div", { class: "senly-checkout__stablecoin-row" }, [
						h("dt", C.addressLabel),
						h("dd", [
							h(AddressText, { address: attempt.address, short: true }),
							h(CopyButton, {
								value: attempt.address,
								label: C.copyLabel,
								copiedLabel: C.addressCopiedMessage,
								accessibleName: C.copyAddressName,
								variant: "icon",
							}),
						]),
					]),
					h("div", { class: "senly-checkout__stablecoin-row" }, [
						h("dt", C.networkLabel),
						h("dd", [
							networkLogo ? h(LogoMark, { logo: networkLogo, size: 16 }) : null,
							h(
								"span",
								{ class: "senly-checkout__stablecoin-value" },
								networkName,
							),
							h(CopyButton, {
								value: networkName,
								label: C.copyLabel,
								copiedLabel: C.copiedLabel,
								accessibleName: `${C.copyLabel} ${C.networkLabel.toLowerCase()}`,
								variant: "icon",
							}),
						]),
					]),
				]),
				props.feeNote
					? h("p", { class: "senly-checkout__stablecoin-fee" }, props.feeNote)
					: null,
				h("p", { class: "senly-checkout__stablecoin-address-block" }, [
					h(AddressText, { address: attempt.address }),
				]),
				h(Note, { tone: "warning" }, () => C.lookAlikeWarning),
				attempt.stage === "partially_paid"
					? h(Note, { tone: "info" }, () =>
							fill(C.remainingNote, { amount, asset }),
						)
					: null,
				props.notes,
				reporting.value
					? h("div", { class: "senly-checkout__stablecoin-txid" }, [
							h(
								"label",
								{ for: inputId, class: "senly-checkout__label" },
								C.transactionIdLabel,
							),
							h("div", { class: "senly-checkout__stablecoin-txid-field" }, [
								h("input", {
									ref: inputRef,
									id: inputId,
									class: "senly-checkout__input",
									value: txId.value,
									autocomplete: "off",
									spellcheck: "false",
									translate: "no",
									onInput: (event: Event) => {
										if (event.target instanceof HTMLInputElement)
											txId.value = event.target.value;
									},
									onKeydown: (event: KeyboardEvent) => {
										if (event.key !== "Enter") return;
										event.preventDefault();
										submit();
									},
								}),
								h(
									"button",
									{
										type: "button",
										class: "senly-checkout__stablecoin-secondary",
										onClick: submit,
									},
									C.transactionIdSubmitLabel,
								),
							]),
						])
					: h(
							"button",
							{
								ref: toggleRef,
								type: "button",
								class: "senly-checkout__stablecoin-link",
								"aria-expanded": "false",
								onClick: () => {
									reporting.value = true;
								},
							},
							C.transactionIdLabel,
						),
			];
		};
	},
});
