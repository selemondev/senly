<script lang="ts">
	import type { WithoutChild } from "bits-ui";
	import { NavigationMenu } from "bits-ui";

	import { cn } from "./cn.js";
	import { setNavigationMenuOpen } from "./navigation-menu-context.js";
	import { openState } from "./popup-state.js";

	let {
		value = $bindable(""),
		class: className,
		"aria-label": ariaLabel,
		ref = $bindable(null),
		children,
		...rest
	}: WithoutChild<NavigationMenu.RootProps> = $props();

	const open = $derived(value !== "");

	setNavigationMenuOpen(() => open);

	const left = $derived.by(() => {
		if (!open || ref === null) return 0;
		const trigger = ref.querySelector<HTMLElement>(
			`[data-slot="navigation-menu-trigger"][data-value="${CSS.escape(value)}"]`,
		);
		return trigger?.offsetLeft ?? 0;
	});

	function viewportVar<Style>(style: Style, name: string): string {
		const match = new RegExp(`--bits-navigation-menu-viewport-${name}:\\s*([^;]+)`).exec(
			String(style ?? ""),
		);
		return match?.[1]?.trim() ?? "auto";
	}
</script>

<NavigationMenu.Root bind:value bind:ref {...rest}>
	{#snippet child({ props })}
		<nav
			{...props}
			aria-label={ariaLabel}
			data-orientation={undefined}
			data-open={open ? "" : undefined}
			data-slot="navigation-menu"
			class={cn("senly-nav-menu", className)}
		>
			{@render children?.()}
			<NavigationMenu.Viewport>
				{#snippet child({ props: viewport })}
					<div
						{...openState(open)}
						role="presentation"
						data-side="bottom"
						data-align="start"
						class="senly-nav-menu__positioner"
						style="position: absolute; top: calc(100% + 8px); left: {left}px; --transform-origin: 0% -8px;"
					>
						<nav
							{...openState(open)}
							data-side="bottom"
							data-align="start"
							data-starting-style={viewport["data-starting-style"]}
							data-ending-style={viewport["data-ending-style"]}
							tabindex="-1"
							class="senly-nav-menu__popup"
							style="--popup-width: {viewportVar(viewport.style, 'width')}; --popup-height: {viewportVar(viewport.style, 'height')};"
						>
							<div
								{...viewport}
								data-orientation={undefined}
								class="senly-nav-menu__viewport"
							></div>
						</nav>
					</div>
				{/snippet}
			</NavigationMenu.Viewport>
		</nav>
	{/snippet}
</NavigationMenu.Root>
