import { getContext, setContext } from "svelte";

import type { SelectItemData } from "./types.js";

const key = Symbol("senly-combobox");

function fold(text: string): string {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

export class ComboboxState {
	query = $state("");
	readonly listId: string;
	readonly #items: () => SelectItemData[];
	readonly #open: () => boolean;
	readonly #setOpen: (open: boolean) => void;
	readonly #onInput: (text: string) => void;

	constructor(
		listId: string,
		items: () => SelectItemData[],
		open: () => boolean,
		setOpen: (open: boolean) => void,
		onInput: (text: string) => void,
	) {
		this.listId = listId;
		this.#items = items;
		this.#open = open;
		this.#setOpen = setOpen;
		this.#onInput = onInput;
	}

	input(text: string): void {
		this.query = text;
		this.#onInput(text);
	}

	get open(): boolean {
		return this.#open();
	}

	set open(next: boolean) {
		this.#setOpen(next);
	}

	get hasItems(): boolean {
		return this.#items().length > 0;
	}

	get filtered(): SelectItemData[] {
		const query = fold(this.query.trim());
		const items = this.#items();
		if (query === "") return items;
		return items.filter((item) => fold(item.label).includes(query));
	}

	get empty(): boolean {
		return this.hasItems && this.filtered.length === 0;
	}
}

export function setCombobox(state: ComboboxState): ComboboxState {
	return setContext(key, state);
}

export function getCombobox(): ComboboxState {
	const state = getContext<ComboboxState | undefined>(key);
	if (!state)
		throw new Error("Combobox parts must be placed inside <Combobox>.");
	return state;
}
