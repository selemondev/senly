<script lang="ts">
	import { Input } from "../input.js";
	import { pad } from "./date-time-parts.js";

	interface Props {
		label: string;
		value: number | undefined;
		limit: number;
		disabled?: boolean;
		onCommit: (value: number) => void;
	}

	let { label, value, limit, disabled, onCommit }: Props = $props();

	let draft = $state<string | null>(null);
	const shown = $derived(draft ?? (value === undefined ? "" : pad(value)));

	function step(delta: number): void {
		draft = null;
		onCommit(((value ?? 0) + delta + limit + 1) % (limit + 1));
	}

	function onkeydown(event: KeyboardEvent): void {
		if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
		event.preventDefault();
		step(event.key === "ArrowUp" ? 1 : -1);
	}

	function oninput(event: Event & { currentTarget: HTMLInputElement }): void {
		const digits = event.currentTarget.value.replace(/\D/g, "").slice(0, 2);
		event.currentTarget.value = digits;
		draft = digits;
		const number = Number(digits);
		if (digits !== "" && number <= limit) onCommit(number);
	}
</script>

<Input
	class="senly-date-time-picker__segment"
	aria-label={label}
	inputmode="numeric"
	autocomplete="off"
	maxlength={2}
	placeholder="00"
	{disabled}
	value={shown}
	{onkeydown}
	{oninput}
	onblur={() => (draft = null)}
/>
