import type { Ref } from "vue";
import { useAttrs } from "vue";

export function useNativeValue<T extends string | number>(
	model: Ref<T | undefined>,
	accept: (value: unknown) => value is T,
): () => ReturnType<typeof useAttrs> {
	const attrs = useAttrs();
	if (model.value === undefined && accept(attrs.value))
		model.value = attrs.value;
	return () => {
		const { value: _value, ...rest } = attrs;
		return rest;
	};
}
