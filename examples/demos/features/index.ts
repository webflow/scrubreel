import type { Feature } from '../shared/types';
import { alpha } from './alpha';
import { markers } from './markers';
import { persist } from './persist';
import { picker } from './picker';
import { pool } from './pool';
import { progressive } from './progressive';

/** First is the default. */
export const FEATURES: Feature[] = [pool, persist, progressive, alpha, markers, picker];

export const featureById = (id: string): Feature =>
	FEATURES.find((f) => f.id === id) ?? FEATURES[0];

/** Each feature's source, by id, for the code panels; read when it is shown, not before. */
const sources = import.meta.glob<string>('./*.ts', { query: '?raw', import: 'default' });

export function featureSource(feature: Feature): Promise<string> {
	const load = sources[`./${feature.id}.ts`];
	if (!load) throw new Error(`scrubreel demo: no source for feature "${feature.id}"`);
	return load();
}
