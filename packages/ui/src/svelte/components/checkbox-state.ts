export function checkedAttributes(checked: boolean, indeterminate = false) {
	return {
		"data-checked": checked && !indeterminate ? "" : undefined,
		"data-unchecked": !checked && !indeterminate ? "" : undefined,
		"data-indeterminate": indeterminate ? "" : undefined,
	};
}

export function labelIds(
	input: HTMLInputElement | null,
	fallback: string,
): string | undefined {
	const labels = Array.from(input?.labels ?? []);
	if (labels.length === 0) return undefined;
	return labels
		.map((label, index) => {
			if (!label.id) label.id = `${fallback}-${index}`;
			return label.id;
		})
		.join(" ");
}

export class LabelClickGuard {
	#pressing = false;

	press(): void {
		this.#pressing = true;
		queueMicrotask(() => {
			this.#pressing = false;
		});
	}

	get pressing(): boolean {
		return this.#pressing;
	}
}
