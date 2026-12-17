<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalDescription from "./modal-description.svelte";

	let {
		ref = $bindable(null),
		...rest
	}: WithoutChild<Dialog.DescriptionProps> = $props();
</script>

<ModalDescription {...rest} part="sheet-description" base="senly-sheet__description" bind:ref />
