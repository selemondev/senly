<script setup>
import Footer from "@components/oss/Footer.vue";
import HeadingSection from "@components/oss/HeadingSection.vue";
import Spacer from "@components/shared/Spacer.vue";

import VitestFeatureGrid from "./FeatureGrid.vue";
import Hero from "./Hero.vue";
import Intro from "./Intro.vue";
</script>

<template>
	<Hero />
	<Intro />
	<HeadingSection heading="Fast. Lightweight. Integrated." />
	<VitestFeatureGrid />
	<Spacer />
	<Footer
		heading="Start testing with SENLY"
		subheading="Supercharge your tests with unparalleled performance made for the modern web"
		button-text="Get started"
		button-link="/guide/"
	/>
</template>
