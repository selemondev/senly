<script lang="ts">
	import { LinkPreview } from "bits-ui";

	import { HoverCardDelays, setHoverCardDelays } from "./hover-card-delays.svelte.js";

	type Props = Omit<LinkPreview.RootProps, "openDelay" | "closeDelay">;

	let { open = $bindable(false), children, ...rest }: Props = $props();

	const delays = setHoverCardDelays(new HoverCardDelays());
</script>

<LinkPreview.Root
	bind:open
	openDelay={delays.open}
	closeDelay={delays.close}
	{...rest}
>
	{@render children?.()}
</LinkPreview.Root>
