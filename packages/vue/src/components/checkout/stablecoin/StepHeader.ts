import type { ComponentPublicInstance, PropType } from "vue";
import { defineComponent, h } from "vue";

export default defineComponent({
	name: "StepHeader",
	props: {
		title: { type: String, required: true },
		backLabel: { type: String, required: true },
		onBack: {
			// SAFETY: Vue checks the runtime Function type; callers pass an optional back callback.
			type: Function as PropType<() => void>,
			default: undefined,
		},
		titleRef: {
			// SAFETY: Vue checks the runtime Function type; callers pass an optional heading ref callback.
			type: Function as PropType<(element: Element | null) => void>,
			default: undefined,
		},
	},
	setup(props) {
		return () =>
			h("div", { class: "senly-checkout__stablecoin-head" }, [
				props.onBack
					? h(
							"button",
							{
								type: "button",
								class: "senly-checkout__stablecoin-back",
								"aria-label": props.backLabel,
								onClick: props.onBack,
							},
							[
								h(
									"svg",
									{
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
									[h("path", { d: "M10 3.5 5.5 8l4.5 4.5" })],
								),
							],
						)
					: null,
				h(
					"h3",
					{
						ref: props.titleRef
							? (element: Element | ComponentPublicInstance | null) =>
									props.titleRef?.(element instanceof Element ? element : null)
							: undefined,
						class: "senly-checkout__stablecoin-title",
						tabindex: "-1",
					},
					props.title,
				),
			]);
	},
});
