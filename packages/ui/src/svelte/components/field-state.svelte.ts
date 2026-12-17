import { getContext, setContext, untrack } from "svelte";

interface FieldOptions {
	required: boolean;
	invalid: boolean;
	disabled: boolean;
	name: string | undefined;
}

const key = Symbol("senly-field");

export class FieldState {
	readonly controlId: string;
	readonly labelId: string;
	labelled = $state(false);
	describedBy = $state<string[]>([]);
	nativeValid = $state<boolean | null>(null);
	validationMessage = $state("");
	readonly #options: () => FieldOptions;

	constructor(id: string, options: () => FieldOptions) {
		this.controlId = `${id}-control`;
		this.labelId = `${id}-label`;
		this.#options = options;
	}

	get required(): boolean {
		return this.#options().required;
	}

	get invalid(): boolean {
		return this.#options().invalid || this.nativeValid === false;
	}

	get nativeInvalid(): boolean {
		return this.nativeValid === false && !this.disabled;
	}

	get disabled(): boolean {
		return this.#options().disabled;
	}

	get name(): string | undefined {
		return this.#options().name;
	}

	get describedById(): string | undefined {
		return this.describedBy.length > 0 ? this.describedBy.join(" ") : undefined;
	}

	describe(id: string): () => void {
		untrack(() => {
			this.describedBy = [...this.describedBy, id];
		});
		return () => {
			this.describedBy = this.describedBy.filter((item) => item !== id);
		};
	}

	validate(control: HTMLInputElement): void {
		this.nativeValid = control.validity.valid;
		this.validationMessage = control.validationMessage;
	}

	label(): () => void {
		this.labelled = true;
		return () => {
			this.labelled = false;
		};
	}
}

export function setField(field: FieldState): FieldState {
	return setContext(key, field);
}

export function getField(): FieldState | undefined {
	return getContext<FieldState | undefined>(key);
}

export function useFieldRequired(): boolean {
	return getField()?.required ?? false;
}

export function fieldStateAttributes(field: FieldState | undefined) {
	return {
		"data-disabled": field?.disabled ? "" : undefined,
		"data-invalid": field?.invalid ? "" : undefined,
	};
}
