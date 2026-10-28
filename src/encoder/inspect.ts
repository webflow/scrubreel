import { stat } from 'node:fs/promises';
import type { ReelHeader } from '../container';
import { readReelHeader } from './manifest';

export interface ReelReport {
	file: string;
	bytes: number;
	header: ReelHeader;
	keyframes: number;
	/** Distance between the first two keyframes: the GOP, unless a marker starts within it. */
	gopObserved: number | null;
	/** Bytes of samples. The rest of the file, header and trailer, is `headerBytes`. */
	sampleBytes: number;
	headerBytes: number;
}

export async function inspectReel(file: string): Promise<ReelReport> {
	const header = await readReelHeader(file);
	const bytes = (await stat(file)).size;
	const keys = header.frames.filter((f) => f.ty === 'key').map((f) => f.i);
	const last = header.frames[header.frames.length - 1];
	const sampleBytes = last ? last.o + last.l : 0;
	return {
		file,
		bytes,
		header,
		keyframes: keys.length,
		gopObserved: keys.length > 1 ? keys[1] - keys[0] : null,
		sampleBytes,
		headerBytes: bytes - sampleBytes
	};
}

/** The report as `scrubreel inspect` prints it. `frames` adds a line per frame. Default false. */
export function formatReport(report: ReelReport, { frames = false } = {}): string {
	const h = report.header;
	const mb = (n: number) => `${(n / 1_000_000).toFixed(2)} MB`;
	const lines = [
		`${report.file}`,
		`  codec       ${h.codec} (${h.type})`,
		`  size        ${h.width}×${h.height}`,
		`  frames      ${h.totalFrames} @ ${h.fps.toFixed(3)} fps (${(h.totalFrames / h.fps).toFixed(2)} s)`,
		`  gop         ${h.gop} (observed ${report.gopObserved ?? '-'}, ${report.keyframes} keyframes)`,
		`  range       ${h.fullRange ? 'full (pc)' : 'limited (tv)'}`,
		`  bytes       ${mb(report.bytes)}: samples ${mb(report.sampleBytes)}, header ${report.headerBytes} B`
	];
	if (frames) {
		lines.push('  frame  type   offset      length  pts(us)');
		for (const f of h.frames) {
			lines.push(
				`  ${String(f.i).padStart(5)}  ${f.ty.padEnd(5)}  ${String(f.o).padStart(10)}  ${String(f.l).padStart(6)}  ${f.t}`
			);
		}
	}
	return lines.join('\n');
}
