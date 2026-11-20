<script>
	import { sectionProgress, smoothProgress } from '@webflow/scrubreel/scroll';
	import { scrubReel } from '@webflow/scrubreel/svelte';
	import { onMount } from 'svelte';

	let { id, reels, section } = $props();

	let progress = $state(0);

	onMount(() => {
		const smoother = smoothProgress((p) => (progress = p));
		const onScroll = () => smoother.to(sectionProgress(section));
		addEventListener('scroll', onScroll, { passive: true });
		onScroll();
		return () => {
			removeEventListener('scroll', onScroll);
			smoother.stop();
		};
	});
</script>

<canvas use:scrubReel={{ reels, reelId: id, progress }}></canvas>
