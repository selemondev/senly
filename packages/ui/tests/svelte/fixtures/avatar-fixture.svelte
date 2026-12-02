<script lang="ts">
	import Avatar from "../../../src/svelte/components/avatar.svelte";
	import AvatarFallback from "../../../src/svelte/components/avatar-fallback.svelte";
	import AvatarImage from "../../../src/svelte/components/avatar-image.svelte";

	let { src, delay }: { src?: string; delay?: number } = $props();
</script>

<Avatar>
	{#if src}<AvatarImage {src} alt="Selemon" />{/if}
	<AvatarFallback {delay}>SB</AvatarFallback>
</Avatar>
