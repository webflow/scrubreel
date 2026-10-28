import { useEffect, useState } from 'react';
import type { Scrubreel } from 'scrubreel';
import { ScrubReel } from 'scrubreel/react';
import { bindScroll } from 'scrubreel/scroll';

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
