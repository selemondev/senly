<script lang="ts">
	import type { Dialog, WithoutChild } from "bits-ui";

	import ModalTitle from "./modal-title.svelte";

	let {
		ref = $bindable(null),
		...rest
	}: WithoutChild<Dialog.TitleProps> = $props();
</script>

<ModalTitle {...rest} part="drawer-title" base="senly-drawer__title" bind:ref />
