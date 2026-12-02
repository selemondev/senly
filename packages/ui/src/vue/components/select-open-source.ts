import type { injectSelectRootContext } from "reka-ui";

type SelectRootContext = NonNullable<
	ReturnType<typeof injectSelectRootContext>
>;

const openedByPointer = new WeakSet<SelectRootContext>();

export function markPointerOpen(
	root: SelectRootContext,
	pointer: boolean,
): void {
	if (pointer) openedByPointer.add(root);
	else openedByPointer.delete(root);
}

export function isPointerOpen(root: SelectRootContext): boolean {
	return openedByPointer.has(root);
}
