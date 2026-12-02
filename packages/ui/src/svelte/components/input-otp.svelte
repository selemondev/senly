<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type InputOTPProps = Omit<HTMLAttributes<HTMLDivElement>, "onchange"> & {
		length?: number;
		value?: string;
		onChange?: (value: string) => void;
		inputMode?: "numeric" | "text";
		disabled?: boolean;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";

	let {
		class: className,
		length = 6,
		value = $bindable(""),
		onChange,
		inputMode = "numeric",
		disabled,
		ref = $bindable(null),
		...rest
	}: InputOTPProps = $props();

	const slots: HTMLInputElement[] = $state([]);
	const chars = $derived(Array.from({ length }, (_, index) => value[index] ?? ""));

	function commit(next: string) {
		value = next;
		onChange?.(next);
	}

	function setChar(index: number, event: Event & { currentTarget: HTMLInputElement }) {
		const raw = event.currentTarget.value;
		const next = chars.slice();
		next[index] = raw.slice(-1);
		event.currentTarget.value = next[index] ?? "";
		commit(next.join("").slice(0, length));
		if (raw && index < length - 1) slots[index + 1]?.focus();
	}

	function onKeyDown(index: number, event: KeyboardEvent) {
		if (event.key === "Backspace" && !chars[index] && index > 0) {
			slots[index - 1]?.focus();
		} else if (event.key === "ArrowLeft" && index > 0) {
			slots[index - 1]?.focus();
		} else if (event.key === "ArrowRight" && index < length - 1) {
			slots[index + 1]?.focus();
		}
	}

	function onPaste(event: ClipboardEvent) {
		event.preventDefault();
		const text = (event.clipboardData?.getData("text") ?? "")
			.replace(/\s/g, "")
			.slice(0, length);
		commit(text);
		slots[Math.min(text.length, length - 1)]?.focus();
	}
</script>

<div
	bind:this={ref}
	data-slot="input-otp"
	class={cn("senly-otp", className)}
	{...rest}
>
	{#each chars as char, index (index)}
		<input
			bind:this={slots[index]}
			value={char}
			inputmode={inputMode}
			maxlength={1}
			{disabled}
			autocomplete={index === 0 ? "one-time-code" : "off"}
			data-slot="input-otp-slot"
			class="senly-otp__slot"
			aria-label={`Digit ${index + 1}`}
			oninput={(event) => setChar(index, event)}
			onkeydown={(event) => onKeyDown(index, event)}
			onpaste={onPaste}
			onfocus={(event) => event.currentTarget.select()}
		/>
	{/each}
</div>
