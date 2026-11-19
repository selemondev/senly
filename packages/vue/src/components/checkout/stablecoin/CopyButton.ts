import type { PropType } from "vue";
import { defineComponent, h, onBeforeUnmount, ref } from "vue";

const COPIED_MS = 1600;

export default defineComponent({
	name: "CopyButton",
	props: {
		value: { type: String, required: true },
		label: { type: String, required: true },
		copiedLabel: { type: String, required: true },
		variant: {
			type: String as PropType<"icon" | "block">,
			default: "icon",
		},
		id: { type: String, default: undefined },
		accessibleName: { type: String, default: undefined },
	},
	setup(props) {
		const copied = ref(false);
		let timer: ReturnType<typeof setTimeout> | undefined;
		onBeforeUnmount(() => clearTimeout(timer));
		const copy = () => {
			navigator.clipboard?.writeText(props.value).then(
				() => {
					copied.value = true;
					clearTimeout(timer);
					timer = setTimeout(() => {
						copied.value = false;
					}, COPIED_MS);
				},
				() => undefined,
			);
		};
		return () => {
			const block = props.variant === "block";
			return [
				h(
					"button",
					{
						id: props.id,
						type: "button",
						class: block
							? "senly-checkout__stablecoin-secondary senly-checkout__copy"
							: "senly-checkout__copy senly-checkout__copy--icon",
						"data-copied": copied.value ? "" : undefined,
						"aria-label":
							props.accessibleName ?? (block ? undefined : props.label),
						title: block ? undefined : (props.accessibleName ?? props.label),
						onClick: copy,
					},
					[
						h(
							"svg",
							{
								class: "senly-checkout__copy-icon",
								viewBox: "0 0 16 16",
								width: "16",
								height: "16",
								fill: "none",
								stroke: "currentColor",
								"stroke-width": "1.5",
								"stroke-linecap": "round",
								"stroke-linejoin": "round",
								"aria-hidden": "true",
								focusable: "false",
							},
							[
								h(
									"g",
									{ class: "senly-checkout__copy-glyph", "data-glyph": "copy" },
									[
										h("rect", {
											x: "5.5",
											y: "5.5",
											width: "8",
											height: "8",
											rx: "1.75",
										}),
										h("path", {
											d: "M10.5 3.5v-.25A1.25 1.25 0 0 0 9.25 2h-5A1.25 1.25 0 0 0 3 3.25v5a1.25 1.25 0 0 0 1.25 1.25h.25",
										}),
									],
								),
								h(
									"g",
									{
										class: "senly-checkout__copy-glyph",
										"data-glyph": "check",
									},
									[h("path", { d: "m3.5 8.5 3 3 6-7" })],
								),
							],
						),
						block
							? h("span", copied.value ? props.copiedLabel : props.label)
							: null,
					],
				),
				h(
					"span",
					{
						class: "senly-checkout__sr-only",
						role: "status",
						"aria-live": "polite",
					},
					copied.value ? props.copiedLabel : "",
				),
			];
		};
	},
});
