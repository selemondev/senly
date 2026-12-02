import type { Ref } from "vue";
import { computed, onMounted, shallowRef, useAttrs, useId } from "vue";

export const HIDDEN_INPUT_STYLE =
	"clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0px; padding: 0px; width: 1px; height: 1px; margin: -1px; position: absolute;";

export function cancelLabelActivation(event: MouseEvent): void {
	event.preventDefault();
}

export function forwardChange(event: Event): void {
	const input = event.currentTarget;
	if (!(input instanceof HTMLInputElement)) return;
	input.checked = !input.checked;
	const control = input.previousElementSibling;
	if (control instanceof HTMLElement) control.click();
}

function findLabel(input: HTMLInputElement): HTMLLabelElement | null {
	const wrapping = input.closest("label");
	if (wrapping) return wrapping;
	if (!input.id) return null;
	return (
		Array.from(input.ownerDocument.querySelectorAll("label")).find(
			(label) => label.htmlFor === input.id,
		) ?? null
	);
}

export function useChoiceLabel(
	input: Readonly<Ref<HTMLInputElement | null>>,
): Readonly<Ref<string | undefined>> {
	const attrs = useAttrs();
	const own = () => {
		const value = attrs["aria-labelledby"];
		return value === undefined || value === null ? undefined : String(value);
	};
	const fallback = `${useId()}-label`;
	const found = shallowRef<string | undefined>();
	onMounted(() => {
		if (attrs["aria-label"] || own() || !input.value) return;
		const label = findLabel(input.value);
		if (!label) return;
		if (!label.id) label.id = fallback;
		found.value = label.id;
	});
	return computed(() => found.value ?? own());
}
