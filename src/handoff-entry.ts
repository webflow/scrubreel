import { startHandoff, type HandoffStartOptions } from './handoff-inline';

(globalThis as unknown as Record<string, unknown>).scrubreelHandoff = {
	start: (options: HandoffStartOptions) => startHandoff(options)
};
