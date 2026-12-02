<script lang="ts">
	import type { AlertDialog, WithoutChild } from "bits-ui";

	import ModalContent from "./modal-content.svelte";

	let {
		ref = $bindable(null),
		...rest
	}: WithoutChild<AlertDialog.ContentProps> = $props();
</script>

<ModalContent {...rest} part="alert-dialog" block="dialog" alert bind:ref />
