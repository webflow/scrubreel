<script setup>
import { sectionProgress, smoothProgress } from '@webflow/scrubreel/scroll';
import { ScrubReel } from '@webflow/scrubreel/vue';
import { onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps({ id: String, reels: Object, section: Object });

const progress = ref(0);
let stop = () => {};

onMounted(() => {
	const smoother = smoothProgress((p) => (progress.value = p));
	const onScroll = () => smoother.to(sectionProgress(props.section));
	addEventListener('scroll', onScroll, { passive: true });
	onScroll();
	stop = () => {
		removeEventListener('scroll', onScroll);
		smoother.stop();
	};
});
onBeforeUnmount(() => stop());
</script>

<template>
	<ScrubReel :reels="reels" :reel-id="id" :progress="progress" />
</template>
