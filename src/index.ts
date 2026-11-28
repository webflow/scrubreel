import { ReelSession, type SessionOptions } from './session';
import type { Reel, ReelOptions } from './handle';

export { ReelSession, WorkerLostError } from './session';
export type { DecodeMode, SessionOptions } from './session';
export type { ProgressTarget, Reel, ReelMode, ReelOptions, ReelState } from './handle';
export type { BackwardSeek, DecoderState, ReelDiagnostics } from './decoder';
export { ReelError } from './log';
export type { ReelLogger } from './log';
export type { FetchInit } from './source';
export type { ReelChunkType, ReelFrameMeta, ReelHeader, ReelMarker } from './container';
export { markerRange, REEL_TAIL_BYTES } from './container';
export {
	discardHandoff,
	discardHandoffs,
	HANDOFF_GLOBAL,
	handoffRegistry,
	takeHandoff,
	takeHandoffs
} from './handoff';
export type { ReelHandoff } from './handoff';
export { startHandoff, startReelHandoff } from './handoff-inline';
export type { HandoffDeps } from './handoff-inline';
export type { HandoffStartOptions } from './handoff-options';
export { loadManifest, pickPoster, pickVariant, resolveReelUrl, suggestTarget } from './manifest';
export type {
	PickOptions,
	PosterVariant,
	ReelCodec,
	ReelManifest,
	ReelOrientation,
	ReelSpec,
	ReelVariant,
	TargetEnv
} from './manifest';
export { AV1_DECODING_PROBE, CODEC_PROBES, probeReelSupport } from './support';
export type { CodecProbe, PowerProbe, ProbeOptions, ReelSupport } from './support';
export { createCanvasSink, fitRect } from './sink';
export { cacheApiStore, memoryStore } from './persist';
export type { ReelStore } from './persist';
export { ReelPool } from './pool';
export type {
	PoolEvent,
	PoolHandle,
	PoolReel,
	PoolReelState,
	ReelPoolOptions,
	VisibilitySource
} from './pool';
export { pickReel } from './pick';
export type { PickedReel, PickReelOptions } from './pick';
export { distanceToViewport, Scrubreel } from './scrubreel';
export type { ElementSource, ReelInput, ScrubreelOptions, ScrubreelReel } from './scrubreel';
export { arrivalTimes, DEFAULT_ARRIVAL_SMOOTH } from './plan';
export type { ArrivalOptions, Arrivals } from './plan';
export type { CanvasFit, CanvasSink, CanvasSinkOptions, FitRect } from './sink';

export { configure, decodeMode, session, shutdown } from './default-session';
import { session } from './default-session';

/**
 * A new `ReelSession`, independent of the default one: its own decode worker, byte cache and
 * options. Dispose it when you are done with it.
 */
export function createSession(options?: SessionOptions): ReelSession {
	return new ReelSession(options);
}

/**
 * Open one reel on the default session: exactly one decoder, driven by you. Returns the handle at
 * once; the last request made before it is `ready` is parked and issued when it is.
 */
export function openReel(url: string, options: ReelOptions): Reel {
	return session().open(url, options);
}

/** Download a reel into the default session's byte cache. Resolves once the whole file is there. */
export function prefetchReel(
	url: string,
	options?: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal }
): Promise<void> {
	return session().prefetch(url, options);
}

/** True when the default session's byte cache holds the whole file. */
export function isReelCached(url: string): boolean {
	return session().isCached(url);
}

/** Register a whole file already in hand under `url`. See `ReelSession.mountBytes`. */
export function mountReelBytes(url: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
	return session().mountBytes(url, bytes);
}

/**
 * Adopt a parse-time handoff on the default session, which the default `handoffs: 'auto'` does by
 * itself. Resolves false, cancelling the handoff, unless its URL is `expectedUrl`. Must run before
 * that URL is opened or prefetched: run later, it still resolves true, and the handoff is dropped
 * without being cancelled. See `ReelSession.adoptHandoff`.
 */
export function adoptHandoff(handoff: unknown, expectedUrl: string): Promise<boolean> {
	return session().adoptHandoff(handoff, expectedUrl);
}
