<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalDescription from "./modal-description.svelte";

	let {
		ref = $bindable(null),
		...rest
	}: WithoutChild<Dialog.DescriptionProps> = $props();
</script>

<ModalDescription {...rest} part="alert-dialog-description" base="senly-dialog__description" bind:ref />
