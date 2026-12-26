import { createMockApi } from './mock/mockApi';

import type { MobileApi } from './contract';

/** M2: solo mock. L'header x-sinfonia-client resta da concordare e non viene inviato. */
export const api: MobileApi = createMockApi({ delayMs: 80 });
