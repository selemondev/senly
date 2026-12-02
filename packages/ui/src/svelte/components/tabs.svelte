<script lang="ts">
	import { Tabs } from "bits-ui";
	import type { Snippet } from "svelte";
	import type { HTMLAttributes } from "svelte/elements";

	import { cn } from "./cn.js";
	import type { TabEntry } from "./tabs-context.js";
	import { setTabsListSettings, setTabsRegistry } from "./tabs-context.js";

	type Props = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
		value?: string;
		onValueChange?: (value: string) => void;
		orientation?: "horizontal" | "vertical";
		ref?: HTMLElement | null;
		children?: Snippet;
	};

	let {
		class: className,
		value = $bindable(""),
		onValueChange,
		orientation = "horizontal",
		ref = $bindable(null),
		children,
		...rest
	}: Props = $props();

	const settings = $state({ activateOnFocus: false, loopFocus: true });
	setTabsListSettings(settings);

	let triggers = $state.raw<TabEntry[]>([]);
	setTabsRegistry({
		register(entry) {
			triggers = [...triggers, entry];
			return () => {
				triggers = triggers.filter((item) => item !== entry);
			};
		},
		selected,
	});

	function firstEnabled(): string {
		return triggers.find((tab) => !tab.disabled)?.value ?? value;
	}

	function resolved(): string {
		const current = triggers.find((tab) => tab.value === value);
		return current && !current.disabled ? value : firstEnabled();
	}

	// Trade-off: while triggers are still registering (server render), only an empty value falls back, so a later matching tab is never pre-empted; other invalid values are fixed after mount.
	function selected(): string {
		if (value === "") return firstEnabled();
		const current = triggers.find((tab) => tab.value === value);
		return current?.disabled ? firstEnabled() : value;
	}

	function select(next: string) {
		value = next;
		onValueChange?.(next);
	}

	$effect(() => {
		const next = resolved();
		if (next !== value) select(next);
	});
</script>

<Tabs.Root
	bind:value={selected, select}
	bind:ref
	{orientation}
	activationMode={settings.activateOnFocus ? "automatic" : "manual"}
	loop={settings.loopFocus}
>
	{#snippet child({ props })}
		<div {...props} {...rest} data-slot="tabs" class={cn("senly-tabs", className)}>
			{@render children?.()}
		</div>
	{/snippet}
</Tabs.Root>
