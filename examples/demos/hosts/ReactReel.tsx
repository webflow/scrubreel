import { useEffect, useState } from 'react';
import type { Scrubreel } from '@webflow/scrubreel';
import { ScrubReel } from '@webflow/scrubreel/react';
import { bindScroll } from '@webflow/scrubreel/scroll';

interface Props {
	id: string;
	reels: Scrubreel;
	section: HTMLElement;
}

export function Scrubbed({ id, reels, section }: Props) {
	const [progress, setProgress] = useState(0);
	useEffect(() => bindScroll({ setProgress }, section), [section]);
	return <ScrubReel reels={reels} reelId={id} progress={progress} />;
}
