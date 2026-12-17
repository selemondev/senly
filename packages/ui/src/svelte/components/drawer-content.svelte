<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalContent from "./modal-content.svelte";

	let {
		ref = $bindable(null),
		...rest
	}: WithoutChild<Dialog.ContentProps> = $props();
</script>

<ModalContent {...rest} part="drawer" block="drawer" bind:ref />
