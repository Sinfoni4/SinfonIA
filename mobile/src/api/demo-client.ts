import { createMockApi } from './mock/mockApi';

import type { MobileApi } from './contract';

/** Solo per la demo (src/demo): l'app vera usa la sessione. */
export const api: MobileApi = createMockApi({ delayMs: 80 });
