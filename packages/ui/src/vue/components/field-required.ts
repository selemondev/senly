import type { Ref } from "vue";
import { inject, provide, shallowRef } from "vue";

const FIELD_REQUIRED = Symbol("senly-field-required");

export function provideFieldRequired(required: Readonly<Ref<boolean>>): void {
	provide(FIELD_REQUIRED, required);
}

export function useFieldRequired(): Readonly<Ref<boolean>> {
	return inject<Readonly<Ref<boolean>>>(FIELD_REQUIRED, shallowRef(false));
}
