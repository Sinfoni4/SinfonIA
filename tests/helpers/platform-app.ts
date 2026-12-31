/** The server with the console, and who enters it with the second factor passed (A3-2). */
import { randomUUID } from 'node:crypto';

import { ContextService } from '../../src/ai/context/context.service.js';
import { DecisionEngine } from '../../src/ai/decision/decision.engine.js';
import { ExecutorService } from '../../src/ai/execution/executor.service.js';
import { InterpreterService } from '../../src/ai/interpreter/interpreter.service.js';
import { NormalizerService } from '../../src/ai/normalization/normalizer.service.js';
import { loadConfig } from '../../src/config/config.js';
import { PracticeApplicationService } from '../../src/core/practice/practice.application.service.js';
import { issuePlatformToken } from '../../src/interface/http/auth/token.js';
import { buildServer } from '../../src/interface/http/server.js';
import { createLogger } from '../../src/shared/logger.js';

import { TEST_AUTH_CONFIG, TEST_AUTH_ENV, testPrincipals } from './auth.js';
import { factorCode, giveFactor } from './second-factor.js';

import type { LoginService } from '../../src/core/identity/login.service.js';
import type { PrismaClient } from '@prisma/client';

type Bearer = { authorization: string };
export type PlatformApp = Awaited<ReturnType<typeof platformApp>>;

export async function platformApp(prisma: PrismaClient, login: LoginService) {
  const cfg = loadConfig({
    NODE_ENV: 'test',
    PORT: '3047',
    DATABASE_URL: process.env.DATABASE_URL!,
    SERVICE_NAME: 'sinfonia-console',
    RATE_LIMIT_PER_MINUTE: '100000',
    RATE_LIMIT_AI_PER_MINUTE: '100000',
    RATE_LIMIT_TENANT_PER_MINUTE: '100000',
    ...TEST_AUTH_ENV,
  });
  const practices = new PracticeApplicationService(prisma);
  const llm = { complete: () => Promise.reject(new Error('no LLM in this test')) };
  const app = buildServer(cfg, createLogger(cfg), {
    principals: testPrincipals(prisma),
    prisma,
    login,
    practiceService: practices,
    interpreterService: new InterpreterService(llm),
    executorService: new ExecutorService({ practiceService: practices }),
    contextService: new ContextService(practices),
    decisionEngine: new DecisionEngine(),
    normalizerService: new NormalizerService(),
  });
  await app.ready();
  return {
    close: () => app.close(),
    code: async (userId: string) => ({ code: await factorCode(prisma, userId) }),
    call: (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, who: Bearer, payload?: object) =>
      app.inject({ method, url, headers: who, ...(payload ? { payload } : {}) }),
    async enter(userId: string): Promise<Bearer> {
      await giveFactor(prisma, userId);
      const { authVersion } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      const session = await prisma.session.create({
        data: {
          userId,
          refreshTokenHash: randomUUID(),
          authVersion,
          codeVerifiedAt: new Date(),
          secondFactorAt: new Date(),
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      const token = issuePlatformToken(
        { userId, sessionId: session.id, authVersion, ttlSeconds: 3600 },
        TEST_AUTH_CONFIG,
      );
      return { authorization: `Bearer ${token}` };
    },
  };
}
