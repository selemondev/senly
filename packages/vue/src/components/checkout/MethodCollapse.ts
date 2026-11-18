import { defineComponent, h, onBeforeUnmount, ref, watch } from "vue";

const METHOD_COLLAPSE_MS = 400;

export default defineComponent({
	name: "MethodCollapse",
	props: {
		open: { type: Boolean, required: true },
	},
	setup(props, { slots }) {
		const mounted = ref(props.open);
		const expanded = ref(props.open);
		let frame: number | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const settle = () => {
			if (frame !== undefined) cancelAnimationFrame(frame);
			clearTimeout(timer);
		};
		watch(
			() => props.open,
			(open) => {
				settle();
				if (open) {
					mounted.value = true;
					frame = requestAnimationFrame(() => {
						expanded.value = true;
					});
					return;
				}
				expanded.value = false;
				timer = setTimeout(() => {
					mounted.value = false;
				}, METHOD_COLLAPSE_MS);
			},
		);
		onBeforeUnmount(settle);
		return () =>
			!props.open && !mounted.value
				? null
				: h(
						"div",
						{
							class: "senly-checkout__collapse",
							"data-open": expanded.value ? "" : undefined,
							inert: !props.open,
						},
						[
							h(
								"div",
								{ class: "senly-checkout__collapse-inner" },
								slots.default?.(),
							),
						],
					);
	},
});
