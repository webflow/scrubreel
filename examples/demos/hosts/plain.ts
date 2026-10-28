import type { Driven, Picture } from '../shared/types';

/**
 * The stand-in for a feature that drives the reel itself: it sets the progress
 * from its own controls, so there is nothing here to bind and nothing to take
 * down. Not listed as a host and not shown in the code panel.
 */
export function drive(_picture: Picture): Driven {
	return { stop() {} };
}
