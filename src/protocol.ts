import type { ReelHeader } from './container';
import type { BackwardSeek, DecoderState, ReelDiagnostics } from './decoder';
import type { FetchInit } from './source';

export type { FetchInit };

export type ReelStats = ReelDiagnostics['stats'];

export type ToWorker =
	| { t: 'init'; fetchInit: FetchInit | null; tailBytes: number; keepTails?: number }
	| { t: 'hold'; on: boolean }
	| {
			t: 'create';
			id: number;
			url: string;
			hardwareAcceleration?: HardwareAcceleration;
			backwardSeek?: BackwardSeek;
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
	| { t: 'pump-body-meta'; url: string; status: number; contentLength: number | null }
	| { t: 'pump-chunk'; url: string; buffer: ArrayBuffer; offset: number; length: number }
	| { t: 'pump-body-done'; url: string }
	| { t: 'pump-body-error'; url: string; message: string }
	| {
			t: 'pump-tail';
			url: string;
			status: number;
			total: number | null;
			buffer: ArrayBuffer | null;
	  };

export type FromWorker =
	| { t: 'hello'; webcodecs: boolean }
	| { t: 'ready'; id: number; header: ReelHeader }
	| { t: 'ready-error'; id: number; message: string }
	| { t: 'frame'; id: number; index: number; frame: VideoFrame; stats: ReelStats }
	| { t: 'state'; id: number; state: DecoderState; message?: string }
	| { t: 'progress'; id?: number; req?: number; loaded: number; total: number }
	| { t: 'prefetch-done'; req: number }
	| { t: 'prefetch-error'; req: number; message: string }
	| { t: 'cached'; url: string }
	| { t: 'bytes'; req: number; url: string; buffer: ArrayBuffer | null }
	| { t: 'diag'; id: number; diagnostics: ReelDiagnostics }
	| { t: 'log'; level: 'warn' | 'error'; code: string; values: string[] };
