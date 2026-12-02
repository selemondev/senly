<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalDescription from "./modal-description.svelte";

	let {
		ref = $bindable(null),
		...rest
	}: WithoutChild<Dialog.DescriptionProps> = $props();
</script>

<ModalDescription {...rest} part="drawer-description" base="senly-drawer__description" bind:ref />
