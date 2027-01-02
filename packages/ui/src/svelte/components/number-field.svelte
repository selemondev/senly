<script lang="ts" module>
	import type { HTMLAttributes } from "svelte/elements";

	export type NumberFieldProps = Omit<
		HTMLAttributes<HTMLDivElement>,
		"children" | "id"
	> & {
		/** The number shown; `null` means the field is empty. */
		value?: number | null;
		onValueChange?: (value: number | null) => void;
		/** Called when a change is settled: on blur, after a key step or when a stepper press ends. */
		onValueCommitted?: (value: number | null) => void;
		min?: number;
		max?: number;
		step?: number;
		smallStep?: number;
		largeStep?: number;
		snapOnStep?: boolean;
		allowWheelScrub?: boolean;
		format?: Intl.NumberFormatOptions;
		locale?: string;
		disabled?: boolean;
		readOnly?: boolean;
		required?: boolean;
		name?: string;
		id?: string;
		placeholder?: string;
		ref?: HTMLDivElement | null;
	};
</script>

<script lang="ts">
	import { cn } from "./cn.js";
	import { getField } from "./field-state.svelte.js";
	import { cleanFloat, isNumeral, numberLocale } from "./number-format.js";

	const uid = $props.id();
	const field = getField();

	let {
		class: className,
		value = $bindable(null),
		onValueChange,
		onValueCommitted,
		min,
		max,
		step = 1,
		smallStep = 0.1,
		largeStep = 10,
		snapOnStep = false,
		allowWheelScrub = false,
		format,
		locale,
		disabled = false,
		readOnly = false,
		required = false,
		name,
		id = field?.controlId ?? `${uid}-input`,
		placeholder,
		ref = $bindable(null),
		...rest
	}: NumberFieldProps = $props();

	const numbers = $derived(numberLocale(locale, format));
	const lower = $derived(min ?? Number.NEGATIVE_INFINITY);
	const upper = $derived(max ?? Number.POSITIVE_INFINITY);
	const isDisabled = $derived(disabled || (field?.disabled ?? false));
	const isRequired = $derived(required || (field?.required ?? false));
	const invalid = $derived(field?.invalid ?? false);
	const atMin = $derived(value !== null && value <= lower);
	const atMax = $derived(value !== null && value >= upper);
	const attrs = $derived({
		"data-disabled": isDisabled ? "" : undefined,
		"data-readonly": readOnly ? "" : undefined,
		"data-required": isRequired ? "" : undefined,
		"data-invalid": invalid ? "" : undefined,
	});

	let input: HTMLInputElement | null = $state(null);
	let text = $state("");
	let editing = false;
	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	let pressed = false;

	$effect(() => {
		const next = numbers.format(value);
		if (!editing) text = next;
	});

	function setValue(next: number | null, direction?: 1 | -1): boolean {
		let resolved = next;
		if (resolved !== null) {
			if (direction !== undefined && snapOnStep && step > 0) {
				const base = min ?? 0;
				const steps = (resolved - base) / step;
				resolved = base + (direction > 0 ? Math.floor(steps + 1e-10) : Math.ceil(steps - 1e-10)) * step;
			}
			resolved = cleanFloat(Math.min(Math.max(resolved, lower), upper));
		}
		if (resolved === value) return false;
		value = resolved;
		onValueChange?.(resolved);
		return true;
	}

	function amount(event: { shiftKey: boolean; altKey: boolean }): number {
		if (event.altKey) return smallStep;
		if (event.shiftKey) return largeStep;
		return step;
	}

	function settleText() {
		if (!editing) return;
		editing = false;
		setValue(numbers.parse(text));
	}

	function increment(size: number, direction: 1 | -1): boolean {
		settleText();
		const changed =
			value === null
				? setValue(Math.min(Math.max(0, lower), upper))
				: setValue(value + size * direction, direction);
		text = numbers.format(value);
		return changed;
	}

	function oninput(event: Event & { currentTarget: HTMLInputElement }) {
		const next = event.currentTarget.value;
		const valid = Array.from(next).every(
			(char) => isNumeral(char) || numbers.allowed.has(char) || /\s/.test(char),
		);
		if (!valid) {
			event.currentTarget.value = text;
			return;
		}
		editing = true;
		text = next;
		if (next.trim() === "") {
			setValue(null);
			return;
		}
		const parsed = numbers.parse(next);
		if (parsed !== null && parsed !== value) {
			value = parsed;
			onValueChange?.(parsed);
		}
	}

	function onblur() {
		if (isDisabled || readOnly) return;
		const hadInput = editing;
		settleText();
		text = numbers.format(value);
		if (hadInput) onValueCommitted?.(value);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || isDisabled || readOnly) return;
		if (event.ctrlKey || event.metaKey) return;
		const stepKey = event.key === "ArrowUp" || event.key === "ArrowDown";
		if (event.altKey && !stepKey) return;
		let changed = false;
		if (stepKey) {
			changed = increment(amount(event), event.key === "ArrowUp" ? 1 : -1);
		} else if (event.key === "Home" && min !== undefined) {
			settleText();
			changed = setValue(min);
		} else if (event.key === "End" && max !== undefined) {
			settleText();
			changed = setValue(max);
		} else if (
			event.key.length === 1 &&
			!isNumeral(event.key) &&
			!numbers.allowed.has(event.key) &&
			event.key !== " "
		) {
			event.preventDefault();
			return;
		} else {
			return;
		}
		event.preventDefault();
		text = numbers.format(value);
		if (changed) onValueCommitted?.(value);
	}

	function onwheel(event: WheelEvent) {
		if (!allowWheelScrub || isDisabled || readOnly) return;
		if (document.activeElement !== input || event.deltaY === 0) return;
		event.preventDefault();
		if (increment(amount(event), event.deltaY < 0 ? 1 : -1)) {
			onValueCommitted?.(value);
		}
	}

	function stopHold() {
		clearTimeout(holdTimer);
		holdTimer = undefined;
		window.removeEventListener("pointerup", endHold);
		window.removeEventListener("pointercancel", endHold);
	}

	function endHold() {
		stopHold();
		onValueCommitted?.(value);
	}

	function hold(direction: 1 | -1, size: number, delay: number) {
		holdTimer = setTimeout(() => {
			if (!increment(size, direction)) {
				stopHold();
				return;
			}
			hold(direction, size, 60);
		}, delay);
	}

	function buttonDisabled(direction: 1 | -1): boolean {
		return isDisabled || (direction > 0 ? atMax : atMin);
	}

	function onpointerdown(direction: 1 | -1, event: PointerEvent) {
		stopHold();
		if (event.button !== 0 || readOnly || buttonDisabled(direction)) return;
		event.preventDefault();
		pressed = true;
		if (event.pointerType !== "touch") input?.focus();
		const size = amount(event);
		increment(size, direction);
		window.addEventListener("pointerup", endHold);
		window.addEventListener("pointercancel", endHold);
		hold(direction, size, 400);
	}

	function onclick(direction: 1 | -1, event: MouseEvent) {
		if (pressed) {
			pressed = false;
			return;
		}
		if (readOnly || buttonDisabled(direction)) return;
		if (increment(amount(event), direction)) onValueCommitted?.(value);
	}

	$effect(() => stopHold);
</script>

{#snippet stepper(direction: 1 | -1)}
	{const off = $derived(buttonDisabled(direction))}
	<button
		type="button"
		{...attrs}
		data-disabled={off ? "" : undefined}
		tabindex={-1}
		aria-disabled={off || readOnly ? "true" : "false"}
		disabled={off || readOnly || undefined}
		aria-label={direction > 0 ? "Increase" : "Decrease"}
		aria-controls={id}
		style="user-select: none;"
		class="senly-number-field__button"
		onpointerdown={(event) => onpointerdown(direction, event)}
		onclick={(event) => onclick(direction, event)}
	>
		<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<path
				d={direction > 0 ? "M8 4v8M4 8h8" : "M4 8h8"}
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
			/>
		</svg>
	</button>
{/snippet}

<div
	bind:this={ref}
	{...attrs}
	data-slot="number-field"
	class={cn("senly-number-field", className)}
	{...rest}
>
	<div {...attrs} role="group" class="senly-number-field__group">
		{@render stepper(-1)}
		<input
			bind:this={input}
			{...attrs}
			{id}
			value={text}
			disabled={isDisabled || undefined}
			readonly={readOnly || undefined}
			required={isRequired || undefined}
			inputmode="numeric"
			type="text"
			autocomplete="off"
			autocorrect="off"
			spellcheck="false"
			aria-roledescription="Number field"
			aria-invalid={!isDisabled && invalid ? "true" : undefined}
			aria-labelledby={field?.labelled ? field.labelId : undefined}
			aria-describedby={field?.describedById}
			data-slot="number-field-input"
			aria-required={field?.required || undefined}
			{placeholder}
			class="senly-number-field__input"
			{oninput}
			{onblur}
			{onkeydown}
			{onwheel}
		/>
		{@render stepper(1)}
	</div>
</div>
<input
	type="number"
	name={name ?? field?.name}
	value={value ?? ""}
	{min}
	{max}
	{step}
	disabled={isDisabled || undefined}
	readonly={readOnly || undefined}
	required={isRequired || undefined}
	aria-hidden="true"
	tabindex={-1}
	style="clip-path: inset(50%); overflow: hidden; white-space: nowrap; border: 0px; padding: 0px; width: 1px; height: 1px; margin: -1px; position: absolute;"
/>
