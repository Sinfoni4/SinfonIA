import path from 'node:path';

import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';

import { createMistralOcr } from '../../ai/ocr/mistral-ocr.js';
import { perceptionEnabled } from '../../ai/perception/settings.js';
import { trustedProxies, type AppConfig } from '../../config/config.js';
import { isPlatformPermission, resolvePlatformPrincipal } from '../../core/authz/platform.js';
import { CompanyDocumentService } from '../../core/documents/company-document.service.js';
import { parseUsageRates } from '../../core/usage/usage.service.js';
import { runtimeState } from '../../runtime/runtime.state.js';

import { createAuthHook, isPublicPath } from './auth/auth.hook.js';
import { AuthService } from './auth/auth.service.js';
import { requireAuthContext } from './auth/guards.js';
import { issueAuthToken } from './auth/token.js';
import { mapErrorToHttp } from './errors/error-mapper.js';
import { fail, type ApiFailure } from './errors/http.errors.js';
import {
  buildRateLimitOptions,
  createRefusalLimiter,
  createTenantLimiter,
} from './middleware/rate-limit.js';
import { requestContextHook } from './middleware/request-context.js';
import { aiRoutes } from './routes/ai.routes.js';
import { assistanceRoutes } from './routes/assistance.routes.js';
import { attachmentReviewRoutes } from './routes/attachment-review.routes.js';
import { authRoutes } from './routes/auth.routes.js';
import { callRoutes, platformCallRoutes } from './routes/calls.routes.js';
import { communicationRoutes } from './routes/communications.routes.js';
import { complianceRoutes } from './routes/compliance.routes.js';
import { delegationRoutes } from './routes/delegation.routes.js';
import { documentRoutes } from './routes/document.routes.js';
import { emailIntakeRoutes } from './routes/email-intake.routes.js';
import { equipmentRoutes } from './routes/equipment.routes.js';
import { exciseRoutes, platformExciseRoutes } from './routes/excise.routes.js';
import { foodSafetyRoutes } from './routes/food-safety.routes.js';
import { landRoutes } from './routes/land.routes.js';
import { membersRoutes } from './routes/members.routes.js';
import { networkRoutes } from './routes/network.routes.js';
import { organizationRoutes } from './routes/organization.routes.js';
import { platformPacRuleRoutes } from './routes/pac-rules.routes.js';
import { pacRoutes, platformPacRoutes } from './routes/pac.routes.js';
import { perceptionRoutes, type PerceptionRoutesDeps } from './routes/perception.routes.js';
import { companyAccessRoutes, platformAccessRoutes } from './routes/platform-access.routes.js';
import { platformRoutes } from './routes/platform.routes.js';
import { practiceRoutes } from './routes/practice.routes.js';
import { platformProductRoutes, productRoutes } from './routes/products.routes.js';
import { sectorRoutes } from './routes/sector.routes.js';
import { uploadLinkRoutes } from './routes/upload-link.routes.js';
import { voiceRoutes, type VoiceRoutesDeps } from './routes/voice.routes.js';
import { wasteRoutes } from './routes/waste.routes.js';
import { isPagePath, MOBILE_BASE, WEB_BASE, webRoutes } from './routes/web.routes.js';
import { whatsappRoutes, type WhatsAppRoutesOptions } from './routes/whatsapp.routes.js';
import { wineryRoutes } from './routes/winery.routes.js';

import type { ContextService } from '../../ai/context/context.service.js';
import type { DecisionEngine } from '../../ai/decision/decision.engine.js';
import type { ExecutorService } from '../../ai/execution/executor.service.js';
import type { InterpreterService } from '../../ai/interpreter/interpreter.service.js';
import type { NormalizerService } from '../../ai/normalization/normalizer.service.js';
import type { PdfOcr } from '../../ai/ocr/mistral-ocr.js';
import type { AITracer } from '../../ai/tracing/ai.tracer.js';
import type { PrincipalResolver } from '../../core/authz/authorization.service.js';
import type { Permission } from '../../core/authz/permissions.js';
import type { PlatformPermission } from '../../core/authz/platform.js';
import type { ComplianceService } from '../../core/compliance/compliance.service.js';
import type { EmailIntakeService } from '../../core/email-intake/email-intake.service.js';
import type { InvoiceReaders } from '../../core/excise/excise-invoice-reader.js';
import type { ChannelLinkService } from '../../core/identity/channel-link.service.js';
import type { ChatInviteService } from '../../core/identity/chat-invite.service.js';
import type { LoginService } from '../../core/identity/login.service.js';
import type { PracticeApplicationService } from '../../core/practice/practice.application.service.js';
import type { UploadLinkService } from '../../core/upload-links/upload-link.service.js';
import type { StorageService } from '../../data/storage/storage.service.js';
import type { AppLogger } from '../../shared/logger.js';
import type { AppChat } from '../conversation/app-chat.js';
import type { PrismaClient } from '@prisma/client';

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Permission the route needs; "authenticated" = any signed-in member; "platform:…" = the
     * platform console (only under /platform/, G1), for both its roles or for the owner alone
     * (A3-1). Checked at startup.
     */
    permission?: Permission | 'authenticated' | PlatformPermission;
  }
}

export type ServerDeps = {
  practiceService: PracticeApplicationService;
  /** Loads the caller's current role from the database (see createPrismaPrincipalResolver). */
  principals: PrincipalResolver;
  // Optional so that tests and tools can build the server without the compliance module.
  complianceService?: ComplianceService;
  // Present only when the WhatsApp channel is configured.
  whatsappWebhook?: WhatsAppRoutesOptions;
  interpreterService: InterpreterService;
  executorService: ExecutorService;
  contextService: ContextService;
  decisionEngine: DecisionEngine;
  normalizerService: NormalizerService;
  tracer?: AITracer;
  /** Database for the members administration (MF5); routes absent when not given. */
  prisma?: PrismaClient;
  /** Email login and invitations (MF6); routes absent when not given. */
  login?: LoginService;
  /** Fase IMP-2: the real import of member companies (it invites by email). */
  memberImport?: { emailsPerMinute: number };
  /**
   * Email login is on (AUTH_EMAIL_LOGIN). `login` may exist without it, only for the Telegram
   * Mini App: then no email routes, invitations or platform console. Default on.
   */
  emailLogin?: boolean;
  /** Telegram Mini App: the bot token (tests); otherwise TELEGRAM_BOT_TOKEN. */
  telegramBotToken?: string;
  /** AGX-10: verified chat links, listed and revoked from the dashboard. */
  channelLinks?: ChannelLinkService;
  /** Personal Telegram links: invitations by link and one's own link. */
  chatInvites?: ChatInviteService;
  /** The assistant of the Telegram Mini App. */
  appChat?: AppChat;
  /** Dictation in the Mini App and the dashboard; absent: no dictation (the button is hidden). */
  dictation?: VoiceRoutesDeps;
  /** The attachment storage, for the logos of the organizations; the logo routes need it. */
  storage?: StorageService;
  /** Fase 2A: the archive of documents (the one shared with the chat); built here otherwise. */
  documentService?: CompanyDocumentService;
  /** Upload by email (documenti@), when configured. */
  emailIntake?: EmailIntakeService;
  /** Upload links for external people (built with the email sender and the dashboard address). */
  uploadLinks?: UploadLinkService;
  /** ART-A2a (tests): the readers of the fuel invoices, and the OCR instead of Mistral. */
  exciseInvoices?: {
    readers?: InvoiceReaders;
    ocr?: PdfOcr | null;
    speShadow?: boolean;
    xml?: boolean;
  };
  /** SPE F1b (tests): the page count of a PDF without the worker thread. */
  perception?: Pick<PerceptionRoutesDeps, 'countPdfPages' | 'voice' | 'copy'>;
};

/** Access tokens issued by a login session last 10 minutes (§5, D7). */
export const SESSION_ACCESS_TOKEN_TTL_SECONDS = 600;

export function buildServer(config: AppConfig, logger: AppLogger, deps: ServerDeps) {
  // Interface Layer: HTTP transport only.
  // No business logic here. No direct DB access. No AI calls.
  const storage = deps.storage;
  const app = Fastify({
    loggerInstance: logger,
    // Behind nginx: the real client address comes from X-Forwarded-For, believed only when the
    // connection comes from a configured proxy (rate limits per address, logs).
    trustProxy: trustedProxies(config),
  });

  // Request context and logging correlation (requestId).
  app.addHook('onRequest', requestContextHook);

  // V5: what no route answered (a body too large, a limit, a surprise) has the answer of the
  // others: never the message of an unexpected error, which goes only to the log, without values.
  app.setErrorHandler((err: unknown, _req, reply) => {
    if (isAnswer(err))
      return reply.status(err.statusCode).send(fail(err.error.code, err.error.message));
    const mapped = mapErrorToHttp(err, reply.log);
    return reply.status(mapped.statusCode).send(fail(mapped.code, mapped.message));
  });

  // V5: the answers of the API hold the data of a company: no browser or proxy keeps a copy. The
  // pages hold none and say themselves how long they last. Camera and microphone are used by the
  // pages of SinfonIA only; the position, never.
  app.addHook('onRequest', (req, reply, next) => {
    if (!isPagePath(req.url.split('?')[0] ?? '')) reply.header('cache-control', 'no-store');
    reply.header('permissions-policy', 'camera=(self), microphone=(self), geolocation=()');
    next();
  });

  // Authentication is required for every route except liveness/readiness.
  const authService = new AuthService({
    secret: config.AUTH_SECRET,
    issuer: config.AUTH_ISSUER,
    audience: config.AUTH_AUDIENCE,
    defaultTtlSeconds: config.AUTH_TTL_SECONDS,
  });
  const prisma = deps.prisma;
  app.addHook(
    'onRequest',
    createAuthHook(
      authService,
      deps.principals,
      prisma ? (identity) => resolvePlatformPrincipal(prisma, identity) : undefined,
      // As wide as a whole organization: many people may share one address.
      createRefusalLimiter(config.RATE_LIMIT_TENANT_PER_MINUTE),
    ),
  );

  // Every authenticated route must declare the permission it needs: a route without one does
  // not start, so none can be added without going through the authorization service.
  app.addHook('onRoute', (route) => {
    const onConsole = route.url.startsWith('/platform/');
    // The console and the organizations never share a route (G1).
    if (onConsole !== isPlatformPermission(route.config?.permission)) {
      throw new Error(
        `Route ${route.method.toString()} ${route.url}: "platform:…" is for /platform/ routes only`,
      );
    }
    if (isPublicPath(route.url) || route.config?.permission) return;
    throw new Error(`Route ${route.method.toString()} ${route.url} declares no permission`);
  });

  // Security headers, per-user/per-tenant request limits (stricter on the AI endpoint).
  const limits = {
    perUserPerMinute: config.RATE_LIMIT_PER_MINUTE,
    aiPerMinute: config.RATE_LIMIT_AI_PER_MINUTE,
    perTenantPerMinute: config.RATE_LIMIT_TENANT_PER_MINUTE,
  };
  // Both plugins are registered on the root instance (not encapsulated), before the routes.
  // Strict content policy (B7): the dashboard loads only its own files and talks only to this API.
  void app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        // ART-A4b: the PDF of a fuel invoice beside its lines, downloaded by the page as a blob.
        frameSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  });
  void app.register(rateLimit, buildRateLimitOptions(limits));
  app.addHook('preHandler', createTenantLimiter(limits.perTenantPerMinute));

  // Liveness: the process can answer HTTP.
  app.get('/healthz', () => ({
    status: 'ok',
    uptimeSeconds: Math.round(process.uptime()),
    mode: runtimeState.getMode(),
  }));

  // Readiness: traffic can be served only while the database is reachable.
  app.get('/readyz', (_req, reply) => {
    const snapshot = runtimeState.snapshot();
    const ready = snapshot.dbReachable && snapshot.mode !== 'CIRCUIT_OPEN';

    return reply.status(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        database: {
          reachable: snapshot.dbReachable,
          lastCheck: snapshot.lastDbCheck,
        },
      },
    });
  });

  app.get('/auth/whoami', { config: { permission: 'authenticated' } }, (req) => {
    const auth = requireAuthContext(req);
    return {
      subject: auth.userId,
      tenantId: auth.tenantId,
      role: auth.role,
    };
  });

  // Multipart uploads: one file per request, size capped at the attachment limit.
  void app.register(multipart, {
    limits: { fileSize: config.ATTACHMENT_MAX_BYTES, files: 1, fields: 5 },
  });

  // Routes (HTTP only): business logic lives in Core / AI.
  void app.register(practiceRoutes, { ...deps, maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES });
  void app.register(aiRoutes, deps);
  if (deps.dictation) void app.register(voiceRoutes, deps.dictation);
  if (deps.whatsappWebhook) {
    void app.register(whatsappRoutes, deps.whatsappWebhook);
  }
  if (deps.prisma) {
    void app.register(membersRoutes, {
      prisma: deps.prisma,
      // Invitations are sent by email: only with email login.
      login: deps.emailLogin === false ? undefined : deps.login,
      channelLinks: deps.channelLinks,
      chatInvites: deps.chatInvites,
    });
    void app.register(attachmentReviewRoutes, { prisma: deps.prisma });
    void app.register(assistanceRoutes, { prisma: deps.prisma });
    void app.register(companyAccessRoutes, { prisma: deps.prisma });
    void app.register(networkRoutes, {
      prisma: deps.prisma,
      ...(deps.memberImport ? { memberImport: deps.memberImport } : {}),
    });
    void app.register(communicationRoutes, { prisma: deps.prisma });
    void app.register(landRoutes, { prisma: deps.prisma });
    void app.register(pacRoutes, {
      prisma: deps.prisma,
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(storage ? { storage } : {}),
    });
    // Fase 7A-1: the calls for grants.
    void app.register(callRoutes, {
      prisma: deps.prisma,
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(storage ? { storage } : {}),
    });
    // Fase 7B-1 (AGR-09): waste and RENTRI.
    void app.register(wasteRoutes, {
      prisma: deps.prisma,
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(storage ? { storage } : {}),
    });
    // Fase 7C-1 (AGR-07): food safety and self-control (HACCP).
    void app.register(foodSafetyRoutes, {
      prisma: deps.prisma,
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(storage ? { storage } : {}),
    });
    // Fase ART-A1-2b (ART-32): the vehicles and km of the excise refund.
    void app.register(exciseRoutes, {
      prisma: deps.prisma,
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(storage ? { storage } : {}),
      // ART-A2a: scanned fuel invoices read by Mistral OCR, when the server has it on.
      invoiceOcr:
        deps.exciseInvoices?.ocr !== undefined
          ? deps.exciseInvoices.ocr
          : config.EXCISE_CLOUD_OCR && config.MISTRAL_API_KEY
            ? createMistralOcr({ apiKey: config.MISTRAL_API_KEY, model: config.MISTRAL_OCR_MODEL })
            : null,
      ...(deps.exciseInvoices?.readers ? { invoiceReaders: deps.exciseInvoices.readers } : {}),
      // SPE F3a: the shadow comparison, only when turned on.
      speShadow: deps.exciseInvoices?.speShadow ?? config.EXCISE_SPE_SHADOW,
      // SPE F4: the electronic invoices, only when turned on.
      xmlInvoices: deps.exciseInvoices?.xml ?? config.EXCISE_XML,
    });
    // SPE F1b (ADR-006): the API v1 of the perception engine, only when turned on.
    if (config.PERCEPTION_API) {
      void app.register(perceptionRoutes, {
        prisma: deps.prisma,
        ...(storage ? { storage } : {}),
        maxFileBytes: config.ATTACHMENT_MAX_BYTES,
        maxFiles: config.PERCEPTION_MAX_FILES,
        maxPages: config.PERCEPTION_MAX_PAGES,
        // ADR-007/008: cloud_eu only with the server switch; otherwise nothing leaves the server.
        mode: config.PERCEPTION_CLOUD_OCR ? 'CLOUD_EU' : 'LOCAL_ONLY',
        ...deps.perception,
      });
    }
    // Fase 7D-1 (AGR-04): the cellar and its registers.
    void app.register(wineryRoutes, {
      prisma: deps.prisma,
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(storage ? { storage } : {}),
    });
    void app.register(productRoutes, { prisma: deps.prisma });
    void app.register(equipmentRoutes, { prisma: deps.prisma });
    void app.register(sectorRoutes, {
      prisma: deps.prisma,
      ...(deps.complianceService ? { complianceService: deps.complianceService } : {}),
      ...(storage ? { storage } : {}),
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
    });
    void app.register(delegationRoutes, {
      prisma: deps.prisma,
      practiceService: deps.practiceService,
    });
    // Fase 2A: the archive of the company's documents.
    void app.register(documentRoutes, {
      prisma: deps.prisma,
      ...(storage ? { storage } : {}),
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(deps.documentService ? { documentService: deps.documentService } : {}),
    });
    // Upload by email: emails waiting for an organization and the files of «Da smistare».
    void app.register(emailIntakeRoutes, {
      prisma: deps.prisma,
      ...(storage ? { storage } : {}),
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(deps.documentService ? { documentService: deps.documentService } : {}),
      ...(deps.emailIntake ? { emailIntake: deps.emailIntake } : {}),
      ...(config.EMAIL_INTAKE_ADDRESS ? { address: config.EMAIL_INTAKE_ADDRESS } : {}),
    });
    // Upload links: made by the people of the organization, used by external people.
    void app.register(uploadLinkRoutes, {
      prisma: deps.prisma,
      principals: deps.principals,
      ...(storage ? { storage } : {}),
      maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      ...(deps.documentService ? { documentService: deps.documentService } : {}),
      ...(deps.uploadLinks ? { uploadLinks: deps.uploadLinks } : {}),
      openPerMinute: config.RATE_LIMIT_AUTH_PER_MINUTE,
      uploadPerMinute: Math.max(config.RATE_LIMIT_AUTH_PER_MINUTE * 3, 30),
    });
    void app.register(organizationRoutes, {
      prisma: deps.prisma,
      complianceService: deps.complianceService,
      ...(deps.appChat ? { appChat: deps.appChat } : {}),
      storage,
    });
  }
  if (deps.login) {
    const tokenConfig = {
      secret: config.AUTH_SECRET,
      issuer: config.AUTH_ISSUER,
      audience: config.AUTH_AUDIENCE,
      defaultTtlSeconds: SESSION_ACCESS_TOKEN_TTL_SECONDS,
    };
    void app.register(authRoutes, {
      login: deps.login,
      issueAccessToken: (grant) => issueAuthToken(grant, tokenConfig),
      issuePlatformToken: (grant) => authService.issuePlatform(grant),
      accessTokenTtlSeconds: SESSION_ACCESS_TOKEN_TTL_SECONDS,
      perMinute: config.RATE_LIMIT_AUTH_PER_MINUTE,
      telegramBotToken: deps.telegramBotToken ?? process.env.TELEGRAM_BOT_TOKEN?.trim(),
      // Shown codes and a signed preview of the Mini App: development only (the config refuses
      // AUTH_DEV_SHOW_CODE elsewhere).
      devTelegramWebApp: config.AUTH_DEV_SHOW_CODE,
      emailLogin: deps.emailLogin !== false,
      voiceInput: Boolean(deps.dictation),
      ...(config.PERCEPTION_API && deps.prisma
        ? { perception: (orgId: string) => perceptionEnabled(deps.prisma!, orgId) }
        : {}),
      mobileApp: Boolean(config.MOBILE_DIST_DIR),
    });
    // The platform console needs the login service (confirmation codes, first invitations).
    if (deps.prisma && deps.emailLogin !== false) {
      void app.register(platformProductRoutes, { prisma: deps.prisma });
      void app.register(platformPacRoutes, { prisma: deps.prisma });
      void app.register(platformPacRuleRoutes, { prisma: deps.prisma });
      void app.register(platformExciseRoutes, { prisma: deps.prisma });
      void app.register(platformCallRoutes, {
        prisma: deps.prisma,
        maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
        ...(storage ? { storage } : {}),
      });
      void app.register(platformAccessRoutes, {
        prisma: deps.prisma,
        login: deps.login,
        practices: deps.practiceService,
        documents: deps.documentService ?? new CompanyDocumentService(deps.prisma),
      });
      void app.register(platformRoutes, {
        prisma: deps.prisma,
        login: deps.login,
        services: {
          telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
          whatsapp: Boolean(config.WHATSAPP_ACCESS_TOKEN),
          webhook: Boolean(config.OUTBOX_WEBHOOK_SECRET),
          ai: config.ENABLE_LLM ? config.LLM_PROVIDER : null,
        },
        locations: {
          storageDir:
            config.STORAGE_DRIVER === 'local'
              ? path.resolve(config.STORAGE_LOCAL_DIR ?? path.join('.runtime', 'storage'))
              : null,
          backupDir: config.BACKUP_DIR ? path.resolve(config.BACKUP_DIR) : null,
          databaseName: databaseNameOf(config.DATABASE_URL),
        },
        usageRates: parseUsageRates(config.USAGE_RATES),
        storage,
      });
    }
  }
  if (deps.complianceService) {
    void app.register(complianceRoutes, { complianceService: deps.complianceService });
  }
  if (config.WEB_DIST_DIR) {
    void app.register(webRoutes, { distDir: config.WEB_DIST_DIR, base: WEB_BASE });
  }
  if (config.MOBILE_DIST_DIR) {
    void app.register(webRoutes, { distDir: config.MOBILE_DIST_DIR, base: MOBILE_BASE });
  }

  // Future-ready: auth middleware, rate limiting (structure only).
  return app;
}

/** An answer already made (the limits), thrown by its plugin. */
function isAnswer(err: unknown): err is ApiFailure & { statusCode: number } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'success' in err &&
    err.success === false &&
    'statusCode' in err &&
    typeof err.statusCode === 'number'
  );
}

/** The database name of a connection URL, without anything else of it. */
function databaseNameOf(url: string): string | null {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || null;
  } catch {
    return null;
  }
}
