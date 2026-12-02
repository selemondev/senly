<script setup lang="ts">
import { TOAST_AVOID_ATTRIBUTE } from "../../lib/toast-lift";

const avoid = { [TOAST_AVOID_ATTRIBUTE]: "" };
</script>

<template>
	<div v-bind="avoid" data-slot="sidebar-footer" class="senly-sidebar__footer">
		<slot />
	</div>
</template>
