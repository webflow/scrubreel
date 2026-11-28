import type { ReelHeader } from './container';
import type { BackwardSeek, DecoderState, ReelDiagnostics } from './decoder';
import type { FetchInit } from './source';

export type { FetchInit };

export type ReelStats = ReelDiagnostics['stats'];

/** An error as it crosses the worker boundary: a `ReelError` keeps its code and values. */
type WireError = { message: string; code?: string; values?: string[] };

export type ToWorker =
	| { t: 'init'; fetchInit: FetchInit | null; tailBytes: number; keepTails?: number }
	| { t: 'hold'; on: boolean }
	| {
			t: 'create';
			id: number;
			url: string;
			hardwareAcceleration?: HardwareAcceleration;
			backwardSeek?: BackwardSeek;
			keepFrames?: number;
			wantProgress: boolean;
	  }
	| { t: 'set-frame'; id: number; index: number }
	| { t: 'set-backward'; id: number; mode: BackwardSeek }
	| { t: 'invalidate'; id: number }
	| { t: 'dispose'; id: number; evictCache: boolean }
	| {
			t: 'prefetch';
			req: number;
			url: string;
			wantProgress: boolean;
			priority?: 'high' | 'low' | 'auto';
	  }
	| { t: 'abort-prefetch'; req: number }
	| { t: 'evict'; url: string }
	| { t: 'mount'; url: string; buffer: ArrayBuffer }
	| { t: 'read'; req: number; url: string }
	| { t: 'diag'; id: number }
	| { t: 'pump-open'; url: string }
	| {
			t: 'pump-body-meta';
			url: string;
			status: number;
			contentLength: number | null;
			total: number | null;
	  }
	| { t: 'pump-chunk'; url: string; buffer: ArrayBuffer; offset: number; length: number }
	| { t: 'pump-body-done'; url: string }
	| ({ t: 'pump-body-error'; url: string } & WireError)
	| {
			t: 'pump-tail';
			url: string;
			status: number;
			total: number | null;
			buffer: ArrayBuffer | null;
			why?: string;
	  };

export type FromWorker =
	| { t: 'hello'; webcodecs: boolean }
	| { t: 'ready'; id: number; header: ReelHeader }
	| ({ t: 'ready-error'; id: number } & WireError)
	| { t: 'frame'; id: number; index: number; frame: VideoFrame; stats: ReelStats }
	| ({ t: 'state'; id: number; state: DecoderState } & Partial<WireError>)
	| { t: 'progress'; id?: number; req?: number; loaded: number; total: number }
	| { t: 'prefetch-done'; req: number }
	| ({ t: 'prefetch-error'; req: number } & WireError)
	| { t: 'cached'; url: string }
	| { t: 'bytes'; req: number; url: string; buffer: ArrayBuffer | null }
	| { t: 'diag'; id: number; diagnostics: ReelDiagnostics }
	| { t: 'log'; level: 'warn' | 'error'; code: string; values: string[] };
