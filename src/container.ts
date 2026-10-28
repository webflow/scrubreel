import { fail, message } from './log';

/**
 * The `.reel` container: byte for byte activeframe's `.af`, so files
 * interoperate in both directions:
 *
 *   [ raw encoded samples ][ JSON header ][ uint32 LE header offset ]
 */

/** A sample's `EncodedVideoChunk` type: a keyframe, or a frame that needs the ones before it. */
export type ReelChunkType = 'key' | 'delta';

export interface ReelFrameMeta {
	/** Byte offset of this sample within the file. */
	o: number;
	/** Byte length. */
	l: number;
	/** Presentation timestamp, microseconds. Unique per frame: decoder output is matched by it. */
	t: number;
	ty: ReelChunkType;
	/** Frame index. */
	i: number;
}

/**
 * A named frame or frame range: a stop a driver can snap to, a cue, a
 * chapter. The encoder puts a keyframe at `start` unless told not to
 * (`alignKeyframes: false`), so landing there costs one decode. `end`
 * defaults to `start`.
 */
export interface ReelMarker {
	name: string;
	start: number;
	end?: number;
}

/** A marker's inclusive frame range. */
export function markerRange(marker: ReelMarker): [number, number] {
	const end = marker.end ?? marker.start;
	return end >= marker.start ? [marker.start, end] : [end, marker.start];
}

/** The JSON at the end of the file. */
export interface ReelHeader {
	/** The WebCodecs codec string, such as `avc1.640028`. */
	codec: string;
	fps: number;
	totalFrames: number;
	frames: ReelFrameMeta[];
	width: number;
	height: number;
	/** The keyframe interval the encoder was given, in frames. May be a numeric string. */
	gop: number | string;
	/** The codec family: `'h264'`, `'h265'` or `'av1'` in files from scrubreel's encoder. */
	type: string;
	/** Base64 avcC / hvcC / av1C decoder configuration record. */
	description: string;
	/** True for a full-range encode. May be absent, which means limited range. */
	fullRange?: boolean;
	/**
	 * Named frames and ranges, sorted by start. A keyframe sits at each start unless the encode
	 * turned that off. May be absent.
	 */
	markers?: ReelMarker[];
	/**
	 * `'stacked'`: each frame carries the color image in its top half and the
	 * alpha matte (as luma) in its bottom half; the visible picture is
	 * `width × height/2`. Absent means opaque.
	 */
	alpha?: 'stacked';
}

/** The trailer is the file's last four bytes: a uint32 LE header offset. */
export const REEL_TRAILER_BYTES = 4;

/**
 * The default `tailBytes`: the length of the suffix range fetched for the header. Covers a reel
 * of about a thousand frames. A longer header costs one more range request.
 */
export const REEL_TAIL_BYTES = 65536;

/**
 * Read the header offset out of a slice of the file's tail. `bytes` must end
 * exactly at the end of the file. Returns -1 for a trailer that cannot be
 * valid against the given file size.
 */
export function parseTrailer(bytes: Uint8Array, fileSize: number): number {
	if (bytes.byteLength < REEL_TRAILER_BYTES) return -1;
	const view = new DataView(bytes.buffer, bytes.byteOffset + bytes.byteLength - REEL_TRAILER_BYTES);
	const offset = view.getUint32(0, true);
	if (offset <= 0 || offset > fileSize - REEL_TRAILER_BYTES) return -1;
	return offset;
}

/**
 * Parse the header from a tail slice of the file, the last `bytes.length`
 * bytes of a file `fileSize` long. Answers null when the slice does not reach
 * back to the header's start (the caller must fetch a longer tail; the
 * required length is `fileSize - parseTrailer(...)`), and throws on a corrupt
 * trailer or malformed JSON.
 */
export function parseHeaderFromTail(bytes: Uint8Array, fileSize: number): ReelHeader | null {
	const offset = parseTrailer(bytes, fileSize);
	if (offset < 0) throw fail('E1');
	const tailStart = fileSize - bytes.byteLength;
	if (offset < tailStart) return null;
	const headerBytes = bytes.subarray(offset - tailStart, bytes.byteLength - REEL_TRAILER_BYTES);
	return JSON.parse(new TextDecoder().decode(headerBytes)) as ReelHeader;
}

/** Parse the header of a whole file. Throws on a corrupt trailer or malformed JSON. */
export function parseHeader(bytes: Uint8Array): ReelHeader {
	const header = parseHeaderFromTail(bytes, bytes.byteLength);
	if (!header) throw fail('E1');
	return header;
}

/**
 * Build a file's bytes: the sample region as one buffer (frame offsets in
 * `header` are relative to it), then the header JSON, then the trailer.
 */
export function assembleReel(samples: Uint8Array, header: ReelHeader): Uint8Array {
	const json = new TextEncoder().encode(JSON.stringify(header));
	const out = new Uint8Array(samples.byteLength + json.byteLength + REEL_TRAILER_BYTES);
	out.set(samples, 0);
	out.set(json, samples.byteLength);
	new DataView(out.buffer).setUint32(out.byteLength - REEL_TRAILER_BYTES, samples.byteLength, true);
	return out;
}

/** A view onto one sample of a whole file. Throws a `RangeError` when `index` has no frame. */
export function sampleView(bytes: Uint8Array, header: ReelHeader, index: number): Uint8Array {
	const frame = header.frames[index];
	if (!frame) throw new RangeError(message('E2', index));
	return bytes.subarray(frame.o, frame.o + frame.l);
}

/**
 * The highest frame index whose sample lies entirely below the byte watermark `validBytes`.
 * -1 while not even frame 0 has landed. `from` is a previous answer to resume the walk from.
 * Default -1.
 */
export function maxDecodableFrame(frames: ReelFrameMeta[], validBytes: number, from = -1): number {
	let last = from;
	while (last + 1 < frames.length) {
		const next = frames[last + 1];
		if (next.o + next.l > validBytes) break;
		last++;
	}
	return last;
}

/** Bytes that must be present before `frames[index]` can be decoded. */
export function bytesForFrame(frames: ReelFrameMeta[], index: number): number {
	const frame = frames[Math.min(index, frames.length - 1)];
	return frame ? frame.o + frame.l : 0;
}
