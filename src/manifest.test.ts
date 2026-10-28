import { describe, expect, it } from 'vitest';
import {
	pickPoster,
	pickVariant,
	resolveReelUrl,
	suggestTarget,
	type PickOptions,
	type ReelSpec,
	type ReelVariant
} from './manifest';

const pick = (over: Partial<PickOptions> = {}): PickOptions => ({
	codecs: ['h265', 'h264'],
	maxWidth: 1920,
	orientation: 'landscape',
	...over
});

const variants: ReelVariant[] = [
	{ width: 1800, codec: 'h264', gop: 10, file: 'x-1800-h264.reel', bytes: 5430156 },
	{ width: 1800, codec: 'h265', gop: 10, file: 'x-1800-h265.reel', bytes: 6100000 },
	{ width: 1280, codec: 'h264', gop: 8, file: 'x-1280-h264.reel', bytes: 3100000 },
	{ width: 1280, codec: 'h265', gop: 8, file: 'x-1280-h265.reel', bytes: 2900000 },
	{ width: 960, codec: 'h264', gop: 6, file: 'x-960-h264.reel', bytes: 1900000 },
	{ width: 960, codec: 'h265', gop: 6, file: 'x-960-h265.reel', bytes: 2000000 }
];

describe('pickVariant', () => {
	it('picks the smallest file at the rung, not the fancier codec', () => {
		// This pipeline forces -bf 0 / -refs 1 / -tune fastdecode, which strips out
		// most of what HEVC is better at, so h265 is often larger here. A "prefer
		// h265" rule would download more for identical output.
		expect(pickVariant(variants, pick())?.file).toBe('x-1800-h264.reel');
		// ...and the other way round when the measurement says so.
		expect(pickVariant(variants, pick({ maxWidth: 1280 }))?.file).toBe('x-1280-h265.reel');
	});

	it('falls back to h264 when h265 cannot be decoded', () => {
		expect(pickVariant(variants, pick({ codecs: ['h264'], maxWidth: 1280 }))?.file).toBe(
			'x-1280-h264.reel'
		);
	});

	it('uses the h265 rung when it is the only decodable one', () => {
		expect(pickVariant(variants, pick({ codecs: ['h265'] }))?.file).toBe('x-1800-h265.reel');
	});

	it('drops to the narrow rungs on small viewports', () => {
		expect(pickVariant(variants, pick({ maxWidth: 1280 }))?.width).toBe(1280);
		expect(pickVariant(variants, pick({ maxWidth: 960 }))?.width).toBe(960);
	});

	it('never exceeds the target width', () => {
		expect(pickVariant(variants, pick({ maxWidth: 1280 }))!.width).toBeLessThanOrEqual(1280);
	});

	it('still returns something when every rung is wider than the target', () => {
		// The ladder may not reach a tiny target; showing the smallest rung beats
		// showing nothing.
		const wide: ReelVariant[] = [
			{ width: 1920, codec: 'h264', gop: 10, file: 'big.reel', bytes: 10 }
		];
		expect(pickVariant(wide, pick({ maxWidth: 1280 }))?.file).toBe('big.reel');
	});

	it('takes the next rung up from a width, never one at or under it', () => {
		expect(pickVariant(variants, pick({ maxWidth: undefined, width: 750 }))?.width).toBe(960);
		// At a rung exactly, the one above it: a 960 viewport is handed the 1280.
		expect(pickVariant(variants, pick({ maxWidth: undefined, width: 960 }))?.width).toBe(1280);
		expect(pickVariant(variants, pick({ maxWidth: undefined, width: 1279 }))?.width).toBe(1280);
		// Past the ladder, the widest stands.
		expect(pickVariant(variants, pick({ maxWidth: undefined, width: 1800 }))?.width).toBe(1800);
		expect(pickVariant(variants, pick({ maxWidth: undefined, width: 2880 }))?.width).toBe(1800);
	});

	it('keeps a cap over a width', () => {
		expect(pickVariant(variants, pick({ width: 960, maxWidth: 1280 }))?.width).toBe(1280);
		expect(pickVariant(variants, pick({ width: 2880, maxWidth: 1280 }))?.width).toBe(1280);
		// A cap under the whole ladder still hands back its narrowest rung.
		expect(pickVariant(variants, pick({ width: 500, maxWidth: 500 }))?.width).toBe(960);
	});

	it('takes the widest rung when asked for neither', () => {
		expect(pickVariant(variants, pick({ maxWidth: undefined }))?.width).toBe(1800);
	});

	it('returns null when nothing is decodable, so the caller can use the poster', () => {
		expect(pickVariant(variants, pick({ codecs: [] }))).toBeNull();
	});
});

/** The landscape ladder plus a 540×960 portrait cut per codec. */
const mixedVariants: ReelVariant[] = [
	...variants.map((v) => ({ ...v, height: Math.round((v.width * 1012) / 1800 / 2) * 2 })),
	{ width: 540, height: 960, codec: 'h264', gop: 6, file: 'x-540x960-h264.reel', bytes: 1850000 },
	{ width: 540, height: 960, codec: 'h265', gop: 6, file: 'x-540x960-h265.reel', bytes: 1950000 }
];

describe('pickVariant orientation', () => {
	it('a portrait phone takes the portrait cut, smallest decodable file', () => {
		expect(pickVariant(mixedVariants, pick({ maxWidth: 960, orientation: 'portrait' }))?.file).toBe(
			'x-540x960-h264.reel'
		);
	});

	it('a landscape viewport never takes the portrait cut', () => {
		const chosen = pickVariant(mixedVariants, pick({ maxWidth: 960 }));
		expect(chosen?.file).toBe('x-960-h264.reel');
	});

	it('falls back to the landscape ladder when no portrait rung exists', () => {
		// A portrait phone against a pre-ladder manifest behaves exactly as today.
		expect(pickVariant(variants, pick({ maxWidth: 960, orientation: 'portrait' }))?.file).toBe(
			'x-960-h264.reel'
		);
	});

	it('height-less rungs read as landscape', () => {
		expect(pickVariant(variants, pick({ orientation: 'portrait' }))?.file).toBe('x-1800-h264.reel');
	});
});

describe('pickPoster', () => {
	const spec = (posters?: ReelSpec['posters']): ReelSpec => ({
		id: 'x',
		poster: 'x-poster.jpg',
		posterEnd: 'x-poster-end.jpg',
		width: 1800,
		height: 1012,
		variants: mixedVariants,
		posters
	});
	const ladder: ReelSpec['posters'] = [
		{ width: 1800, height: 1012, poster: 'x-poster.jpg', posterEnd: 'x-poster-end.jpg' },
		{ width: 960, height: 540, poster: 'x-poster-960.jpg', posterEnd: 'x-poster-end-960.jpg' },
		{
			width: 540,
			height: 960,
			poster: 'x-poster-540x960.jpg',
			posterEnd: 'x-poster-end-540x960.jpg'
		}
	];

	it('matches the variant exactly when the ladder carries its rung', () => {
		const variant = pickVariant(mixedVariants, pick({ maxWidth: 960 }));
		expect(pickPoster(spec(ladder), { variant: variant, ...pick({ maxWidth: 960 }) }).poster).toBe(
			'x-poster-960.jpg'
		);
	});

	it('follows the variant orientation, not just the viewport', () => {
		const portrait = pick({ maxWidth: 960, orientation: 'portrait' });
		const variant = pickVariant(mixedVariants, portrait);
		expect(pickPoster(spec(ladder), { variant, ...portrait }).poster).toBe('x-poster-540x960.jpg');
	});

	it('takes the largest rung at or under the target when there is no exact fit', () => {
		const variant = pickVariant(mixedVariants, pick({ maxWidth: 1280 }));
		const noMid = [ladder[0], ladder[1]];
		expect(pickPoster(spec(noMid), { variant: variant, ...pick({ maxWidth: 1280 }) }).poster).toBe(
			'x-poster-960.jpg'
		);
	});

	it('answers with the top-level pair when no ladder exists: the legacy manifest', () => {
		const variant = pickVariant(mixedVariants, pick());
		const chosen = pickPoster(spec(), { variant, ...pick() });
		expect(chosen.poster).toBe('x-poster.jpg');
		expect(chosen.width).toBe(1800);
		expect(chosen.height).toBe(1012);
	});

	it('serves the posters-only path from the viewport shape alone', () => {
		expect(
			pickPoster(spec(ladder), {
				variant: null,
				...pick({ orientation: 'portrait', maxWidth: 960 })
			}).poster
		).toBe('x-poster-540x960.jpg');
	});
});

describe('resolveReelUrl', () => {
	it('joins a base and a file, keeping the content hash', () => {
		expect(resolveReelUrl('/reels/', 'x-960-h264.reel?v=9c9d96d2')).toBe(
			'/reels/x-960-h264.reel?v=9c9d96d2'
		);
		expect(resolveReelUrl('https://media.example.com/reels-v3', 'x.reel')).toBe(
			'https://media.example.com/reels-v3/x.reel'
		);
	});

	it('passes absolute files through and treats an empty base as the page', () => {
		expect(resolveReelUrl('/reels', 'https://cdn.example.com/x.reel')).toBe(
			'https://cdn.example.com/x.reel'
		);
		expect(resolveReelUrl('/reels', '/elsewhere/x.reel')).toBe('/elsewhere/x.reel');
		expect(resolveReelUrl('', 'x.reel')).toBe('x.reel');
	});
});

describe('suggestTarget', () => {
	it('answers the viewport width as it is, halved on save-data', () => {
		expect(suggestTarget({ width: 1440, height: 900, touch: false }).width).toBe(1440);
		expect(suggestTarget({ width: 375, height: 812, touch: true }).width).toBe(375);
		expect(suggestTarget({ width: 1440, height: 900, touch: false, saveData: true }).width).toBe(
			720
		);
	});

	it('lands on the rung above the viewport, never the one it equals', () => {
		const phone = suggestTarget({ width: 375, height: 812, touch: false });
		expect(pickVariant(variants, { codecs: ['h264'], ...phone })?.width).toBe(960);
		const exact = suggestTarget({ width: 960, height: 600, touch: false });
		expect(pickVariant(variants, { codecs: ['h264'], ...exact })?.width).toBe(1280);
		const laptop = suggestTarget({ width: 1440, height: 900, touch: false });
		expect(pickVariant(variants, { codecs: ['h264'], ...laptop })?.width).toBe(1800);
	});

	it('asks for portrait only on a narrow portrait touch device', () => {
		expect(suggestTarget({ width: 390, height: 844, touch: true }).orientation).toBe('portrait');
		// A tablet in portrait stays landscape: a cover-fitted landscape rung already delivers.
		expect(suggestTarget({ width: 820, height: 1180, touch: true }).orientation).toBe('landscape');
		expect(suggestTarget({ width: 390, height: 844, touch: false }).orientation).toBe('landscape');
	});
});
