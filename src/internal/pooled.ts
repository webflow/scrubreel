import type { ReelOptions } from '../handle';
import type { PoolHandle, ReelPool } from '../pool';
import type { Scrubreel } from '../scrubreel';

export interface PooledOptions {
	pool?: ReelPool;
	reels?: Scrubreel;
	reelId?: string;
}

export interface Pooled {
	pool: ReelPool;
	reelId: string;
	attach(onFrame: ReelOptions['onFrame']): PoolHandle;
	setProgress(progress: number): void;
}

export function poolFrom(options: PooledOptions): Pooled | null {
	const { reels } = options;
	const pool = reels?.pool ?? options.pool;
	const ids = reels?.ids;
	const reelId = options.reelId ?? (ids?.length === 1 ? ids[0] : undefined);
	if (!pool || !reelId) return null;
	return {
		pool,
		reelId,
		attach: (onFrame) => (reels ? reels.attach(reelId, onFrame) : pool.attach(reelId, onFrame)),
		setProgress: (progress) =>
			reels ? reels.setProgress(reelId, progress) : pool.setProgress(reelId, progress)
	};
}
