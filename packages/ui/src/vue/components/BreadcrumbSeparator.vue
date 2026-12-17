<template>
	<li
		role="presentation"
		aria-hidden="true"
		data-slot="breadcrumb-separator"
		class="senly-breadcrumb__separator"
	>
		<slot>
			<svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
				<path
					d="m6 4 4 4-4 4"
					stroke="currentColor"
					stroke-width="1.5"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
		</slot>
	</li>
</template>
