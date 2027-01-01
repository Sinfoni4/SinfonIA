import path from 'node:path';

import { ContextService } from './ai/context/context.service.js';
import { DecisionEngine } from './ai/decision/decision.engine.js';
import { ExecutorService } from './ai/execution/executor.service.js';
import { FieldBookExtractor } from './ai/field-book/field-book-extractor.js';
import { InterpreterService } from './ai/interpreter/interpreter.service.js';
import { NormalizerService } from './ai/normalization/normalizer.service.js';
import { defaultDocumentOcrService } from './ai/ocr/document-ocr.service.js';
import { createPerceptionReaders } from './ai/perception/documents/readers.js';
import { PERCEPTION_JOB_QUEUED } from './ai/perception/jobs/events.js';
import { PerceptionJobHandler } from './ai/perception/jobs/perception-job.handler.js';
import { deleteExpiredMedia } from './ai/perception/jobs/retention.js';
import { createDisabledLLMClient } from './ai/providers/disabled.provider.js';
import {
  createAzureOpenAIProvider,
  createMistralProvider,
  createOpenAIProvider,
} from './ai/providers/openai.provider.js';
import { createMistralTranscriber } from './ai/speech/transcriber.js';
import { AITracer, type AITraceRecord } from './ai/tracing/ai.tracer.js';
import {
  validateBeforeDecision,
  validateResolvedCommand,
} from './ai/validation/pre-execution.validator.js';
import { emailIntakeSettings, loadConfig, smtpSettings } from './config/config.js';
import { requestAssistance } from './core/assistance/assistance.service.js';
import {
  createPrismaPrincipalResolver,
  type Principal,
} from './core/authz/authorization.service.js';
import { hasCommunications } from './core/communications/communication.service.js';
import { ComplianceService } from './core/compliance/compliance.service.js';
import { GrantExpiringHandler } from './core/delegation/grant-reminders.js';
import { expireDemoAccounts, startDemo } from './core/demo/demo-access.js';
import { CompanyDocumentService, DOCUMENT_OCR } from './core/documents/company-document.service.js';
import { SimulatedEmailSender } from './core/email/email.sender.js';
import { ImapMailbox, readMailbox } from './core/email-intake/email-intake.mailbox.js';
import { EmailIntakeService } from './core/email-intake/email-intake.service.js';
import { registerExcisePerception } from './core/excise/perception/register.js';
import { registerFieldBookPerception } from './core/field-book/perception/register.js';
import { ChannelLinkService } from './core/identity/channel-link.service.js';
import { ChatInviteService } from './core/identity/chat-invite.service.js';
import { LoginService } from './core/identity/login.service.js';
import { setScheduledExport } from './core/identity/member-access.service.js';
import {
  deleteNotificationLogBefore,
  NotificationLogService,
} from './core/notifications/notification-log.service.js';
import { quietHoursResolver } from './core/notifications/quiet-hours.js';
import {
  getCompanyCard,
  revealCompanyIdentifiers,
} from './core/organization/company-card.service.js';
import { AdministratorNamedHandler } from './core/outbox/administrator.handler.js';
import {
  AssistanceRequestedHandler,
  AssistanceUpdatedHandler,
} from './core/outbox/assistance.handler.js';
import {
  AttachmentOcrHandler,
  AttachmentReadHandler,
} from './core/outbox/attachment-ocr.handler.js';
import {
  CommunicationRepliedHandler,
  CommunicationSentHandler,
} from './core/outbox/communication.handler.js';
import { ComplianceReminderHandler } from './core/outbox/compliance-reminder.handler.js';
import { DocumentOcrHandler } from './core/outbox/document-ocr.handler.js';
import {
  ExciseInvoicesToReviewHandler,
  ExciseKmRequestHandler,
} from './core/outbox/excise.handler.js';
import {
  FoodNcClosedHandler,
  FoodNcOpenedHandler,
  FoodReadingsMissedHandler,
  FoodRecallClosedHandler,
  FoodRecallOpenedHandler,
} from './core/outbox/food-safety.handler.js';
import { GrantApplicationStateHandler } from './core/outbox/grant-application.handler.js';
import { GrantCallPublishedHandler } from './core/outbox/grant-call.handler.js';
import { MemberImportInvitationHandler } from './core/outbox/member-import.handler.js';
import { OutboxDispatcher } from './core/outbox/outbox.dispatcher.js';
import {
  PacCaseAssignedHandler,
  PacCaseClosedHandler,
  PacCaseOpenedHandler,
} from './core/outbox/pac-anomaly.handler.js';
import { PacChecklistChangedHandler } from './core/outbox/pac-checklist.handler.js';
import {
  PacRequestAnsweredHandler,
  PacRequestDueHandler,
  PacRequestOpenedHandler,
} from './core/outbox/pac-request.handler.js';
import { PlatformAccessHandler } from './core/outbox/platform-access.handler.js';
import { PracticeExportHandler } from './core/outbox/practice-export.handler.js';
import {
  AttachmentRejectedHandler,
  DocumentRequestedHandler,
  DocumentRequestFulfilledHandler,
  PracticeAssignedHandler,
  PracticeHolderSetHandler,
  PracticeStatusHandler,
} from './core/outbox/practice-status.handler.js';
import { UsageQuotaHandler } from './core/outbox/usage-quota.handler.js';
import { NightlyBackup, registerNightlyBackup } from './core/platform/nightly-backup.js';
import { ATTACHMENT_OCR } from './core/practice/attachment-ocr.js';
import { confirmReadDocument } from './core/practice/attachment-validation.js';
import { practicesWithOpenRequests } from './core/practice/document-request.js';
import { moduleOfTenant } from './core/practice/practice-module.js';
import { PracticeApplicationService } from './core/practice/practice.application.service.js';
import { DocumentRequestDueHandler } from './core/practice/request-reminders.js';
import { SchedulerService } from './core/scheduler/scheduler.service.js';
import { SectorRecordService } from './core/sector/sector-records.service.js';
import { UploadLinkService } from './core/upload-links/upload-link.service.js';
import { perceptionVoice, VoiceRateLimiter } from './core/voice/voice-input.js';
import { createVoiceTranscription } from './core/voice/voice-transcription.js';
import { parseBackupKey } from './data/backup/encrypted-backup.js';
import { databaseName } from './data/backup/pg-tools.js';
import { createPrismaClient } from './data/db/prisma.js';
import { SmtpEmailSender } from './data/email/smtp-email.sender.js';
import { AiTraceRepository } from './data/repositories/ai-trace.repository.js';
import { SchedulerRepository } from './data/repositories/scheduler.repository.js';
import { createStorageService } from './data/storage/storage.factory.js';
import { createAppChat } from './interface/conversation/app-chat.js';
import { PrismaConversationMemory } from './interface/conversation/conversation.memory.js';
import { createFieldBookPort } from './interface/conversation/field-book.port.js';
import { buildServer } from './interface/http/server.js';
import {
  executeCommunicationsCommand,
  type CommunicationsCommand,
} from './interface/telegram/communications.command.js';
import { TelegramAdapter } from './interface/telegram/telegram.adapter.js';
import { TelegramBotService } from './interface/telegram/telegram.bot.js';
import { TelegramClient } from './interface/telegram/telegram.client.js';
import { formatTelegramResponse } from './interface/telegram/telegram.formatter.js';
import { createTelegramNotifier } from './interface/telegram/telegram.notifier.js';
import { createWebhookNotifier } from './interface/webhook/webhook.notifier.js';
import { WhatsAppChannel } from './interface/whatsapp/whatsapp.channel.js';
import { WhatsAppClient } from './interface/whatsapp/whatsapp.client.js';
import { createWhatsAppNotifier } from './interface/whatsapp/whatsapp.notifier.js';
import { validateDatabaseConfig } from './runtime/runtime.db.config.js';
import { forceDatabaseConnect } from './runtime/runtime.db.connect.js';
import { checkDatabaseHealth } from './runtime/runtime.db.health.js';
import { startDbWatcher } from './runtime/runtime.dbWatcher.js';
import { installLifecycleHooks } from './runtime/runtime.lifecycle.js';
import { ALL_INTERFACES, listenWithRetry } from './runtime/runtime.port.js';
import { acquireProcessLock } from './runtime/runtime.processLock.js';
import { runtimeState } from './runtime/runtime.state.js';
import { startBackgroundWorkers } from './runtime/runtime.workers.js';
import { errorLabel } from './shared/errors.js';
import { log } from './shared/log.js';
import { createLogger, type AppLogger } from './shared/logger.js';
import { assertProjectRoot } from './shared/project-root.js';

import type { LLMClient } from './ai/interpreter/interpreter.service.js';
import type { AppConfig } from './config/config.js';
import type { ConversationIdentity } from './interface/conversation/conversation.service.js';

export let runtimeMode: 'HEALTHY' | 'DEGRADED' | 'CIRCUIT_OPEN' = 'HEALTHY';
let httpServer: ReturnType<typeof buildServer> | null = null;
let prismaClient: ReturnType<typeof createPrismaClient> | null = null;

export async function shutdownHttpServer() {
  if (!httpServer) return;

  await httpServer.close();
  httpServer = null;
  log.info('HTTP server closed');
}

export async function disconnectPrismaClient() {
  try {
    if (!prismaClient) return;
    await prismaClient.$disconnect();
  } catch {
    // swallow
  }
}

function createLLMClient(
  config: Pick<
    AppConfig,
    | 'OPENAI_API_KEY'
    | 'ENABLE_LLM'
    | 'OPENAI_MODEL'
    | 'LLM_PROVIDER'
    | 'AZURE_OPENAI_ENDPOINT'
    | 'AZURE_OPENAI_API_KEY'
    | 'AZURE_OPENAI_DEPLOYMENT'
    | 'AZURE_OPENAI_API_VERSION'
    | 'MISTRAL_API_KEY'
    | 'MISTRAL_MODEL'
  >,
): LLMClient {
  if (config.ENABLE_LLM && config.LLM_PROVIDER === 'mistral' && config.MISTRAL_API_KEY) {
    return createMistralProvider({ apiKey: config.MISTRAL_API_KEY, model: config.MISTRAL_MODEL });
  }
  if (
    config.ENABLE_LLM &&
    config.LLM_PROVIDER === 'azure' &&
    config.AZURE_OPENAI_ENDPOINT &&
    config.AZURE_OPENAI_API_KEY &&
    config.AZURE_OPENAI_DEPLOYMENT
  ) {
    return createAzureOpenAIProvider({
      endpoint: config.AZURE_OPENAI_ENDPOINT,
      apiKey: config.AZURE_OPENAI_API_KEY,
      deployment: config.AZURE_OPENAI_DEPLOYMENT,
      apiVersion: config.AZURE_OPENAI_API_VERSION,
    });
  }
  if (config.ENABLE_LLM && config.OPENAI_API_KEY) {
    return createOpenAIProvider({
      apiKey: config.OPENAI_API_KEY,
      model: config.OPENAI_MODEL,
    });
  }
  return createDisabledLLMClient(
    'LLM is disabled via ENABLE_LLM=false or missing the API key of LLM_PROVIDER',
  );
}

// Composition root: wires layers together.
async function main() {
  acquireProcessLock();
  installLifecycleHooks();
  assertProjectRoot();

  const config = loadConfig();
  const logger = createLogger(config);
  const prisma = createPrismaClient(config.DATABASE_URL);
  prismaClient = prisma;

  logger.info({ port: config.PORT }, 'Starting SinfonIA');

  // DB initialization is explicit (`npm run db:setup`) and never runs at app startup.
  const dbConfig = validateDatabaseConfig();

  const connect = await forceDatabaseConnect(prisma);

  const health = await checkDatabaseHealth(prisma);

  const dbOperational = Boolean(dbConfig.valid && connect.ok && health.healthy);
  runtimeState.setDatabaseReachable(dbOperational);

  if (!dbOperational) {
    runtimeMode = 'DEGRADED';
    runtimeState.setMode('DEGRADED');
    if (process.env.NODE_ENV === 'production') {
      logger.fatal('Cannot start: database unreachable (production safety)');
      process.exit(1);
    }
    logger.warn('Database offline: starting in degraded development mode');
  } else {
    runtimeMode = 'HEALTHY';
    runtimeState.setMode('HEALTHY');
    logger.info('Database connection established');
  }

  logger.info({ runtime: runtimeState.snapshot() }, 'Runtime initialized');

  const llm = createLLMClient(config);
  const interpreterService = new InterpreterService({
    llm,
    log: config.NODE_ENV === 'development' ? logger : undefined,
  });
  const storageService = createStorageService(config);
  const practiceService = new PracticeApplicationService(prisma, {
    maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
    storageService,
  });
  // Fase 2A: the archive of the company's documents (dashboard, delegations and chat).
  const documentService = new CompanyDocumentService(prisma, {
    storage: storageService,
    maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
  });
  const executorService = new ExecutorService({ practiceService });
  // A02: the AI gets the sector instructions of the organization's module.
  const contextService = new ContextService(
    practiceService,
    async (tenantId) => (await moduleOfTenant(prisma, tenantId)).aiInstructions,
  );
  const decisionEngine = new DecisionEngine();
  const normalizerService = new NormalizerService();
  const complianceService = new ComplianceService(prisma);

  // Conversation memory (last practice, welcome shown) is kept in the database.
  const conversationMemory = new PrismaConversationMemory(prisma);

  // Natural-language messages from any chat channel go through the same AI pipeline.
  // AI traces are kept in memory and persisted, so they survive restarts.
  const aiTraceRepository = new AiTraceRepository(prisma);
  const tracer = new AITracer(200, { store: aiTraceRepository, log: logger });

  const chatAdapter = new TelegramAdapter({
    memory: conversationMemory,
    // S08: the AI calls from the chat are traced too (they were not before).
    tracer,
    interpreter: interpreterService,
    normalizer: normalizerService,
    decisionEngine,
    validateBeforeDecision,
    validateResolvedCommand,
    executor: executorService,
    contextService,
    formatResponse: formatTelegramResponse,
  });
  // MF6 and AGX-10: email login and the verified chat link share the email sender: SMTP when
  // configured (D11), otherwise simulated (nothing leaves the server; production refuses email
  // login without SMTP).
  const smtp = smtpSettings(config);
  const emailSender = smtp ? SmtpEmailSender.fromSettings(smtp) : new SimulatedEmailSender();
  if (smtp && emailSender instanceof SmtpEmailSender) {
    logger.info({ host: smtp.host, port: smtp.port, secure: smtp.secure }, 'Email: SMTP sender');
    void emailSender
      .verify()
      .catch((err: unknown) =>
        logger.warn(
          { error: err instanceof Error ? err.message : 'unknown error' },
          'Email: SMTP server not reachable or login refused',
        ),
      );
  }
  const channelLinks = config.AUTH_EMAIL_LOGIN
    ? new ChannelLinkService(prisma, emailSender, config.AUTH_SECRET, {
        exposeCodes: config.AUTH_DEV_SHOW_CODE,
        log: logger,
      })
    : undefined;
  // Personal Telegram links (invitation by link, own link): no email needed. The bot's username
  // makes the t.me link; asked to Telegram once when not configured.
  const tgUsername =
    process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '') ||
    (process.env.TELEGRAM_BOT_TOKEN?.trim()
      ? await new TelegramClient(process.env.TELEGRAM_BOT_TOKEN.trim())
          .getMe()
          .then((me) => me.username)
          .catch(() => undefined)
      : undefined);
  const chatInvites = new ChatInviteService(prisma, tgUsername);
  // Demo (staging only): an account of one's own in «SinfonIA Demo» from «/start demo».
  const demoAccess = config.DEMO_ACCESS
    ? (telegramId: string) =>
        startDemo({ prisma, practices: practiceService, compliance: complianceService }, telegramId)
    : undefined;
  // Fase c: voice messages transcribed by Mistral; the seconds are recorded as usage.
  const transcriber =
    config.VOICE_TRANSCRIPTION && config.MISTRAL_API_KEY
      ? createMistralTranscriber({
          apiKey: config.MISTRAL_API_KEY,
          model: config.MISTRAL_TRANSCRIBE_MODEL,
        })
      : null;
  logger.info(
    { enabled: Boolean(transcriber), model: transcriber ? config.MISTRAL_TRANSCRIBE_MODEL : null },
    transcriber ? 'Voice transcription enabled' : 'Voice transcription disabled',
  );
  const transcribeVoice = transcriber ? createVoiceTranscription(prisma, transcriber) : undefined;
  // One hourly count per person for the voice messages of the chat and the dictation.
  const voiceLimiter = new VoiceRateLimiter();
  const conversationDeps = {
    prisma,
    chatInvites,
    ...(transcribeVoice ? { transcribeVoice, voiceLimiter } : {}),
    ...(demoAccess ? { demoAccess } : {}),
    ...(channelLinks ? { channelLinks } : {}),
    // A2: «Modifica» under a document points to the dashboard page of the documents to verify.
    ...(config.WEB_PUBLIC_URL ? { reviewUrl: `${config.WEB_PUBLIC_URL}/app/verifica` } : {}),
    // Telegram Mini App: offered in chat only when on and reachable over https.
    ...(config.TELEGRAM_MINIAPP && config.WEB_PUBLIC_URL?.startsWith('https://')
      ? { miniAppUrl: `${config.WEB_PUBLIC_URL}/app/tg` }
      : {}),
    scheduledExport: (orgId: string, userId: string, enabled: boolean) =>
      setScheduledExport(prisma, orgId, userId, enabled, { userId }),
    // Fase 2E: «📣 Comunicazioni» in the menu of who belongs to a network or received some.
    hasCommunications: (tenantId: string) => hasCommunications(prisma, tenantId),
    // Fase 2D: «comunicazioni» and «letto <codice>».
    communications: (
      command: CommunicationsCommand,
      ctx: Parameters<typeof executeCommunicationsCommand>[2],
    ) => executeCommunicationsCommand(prisma, command, ctx),
    // A1: «conferma» in chat confirms the data of one's own document as read.
    confirmDocument: (input: {
      tenantId: string;
      userId: string;
      practiceId: string;
      attachmentId: string;
    }) => confirmReadDocument(prisma, input),
    // H10: «parla con un operatore» records a request for the dashboard and tells the operators.
    requestAssistance: (input: Parameters<typeof requestAssistance>[1]) =>
      requestAssistance(prisma, input),
    // AGX-12a: «🏢 La mia azienda» in chat; the full codes only to who manages it, audited.
    companyCard: (actor: Principal) => getCompanyCard(prisma, complianceService, actor),
    practicesWithOpenRequests: (input: { tenantId: string; userId: string }) =>
      practicesWithOpenRequests(prisma, input),
    // Fase 2A: a chat file kept in the company's archive, to be checked in the dashboard.
    archiveDocument: async (
      actor: Principal,
      file: Parameters<CompanyDocumentService['upload']>[1],
    ) => {
      const doc = await documentService.upload({ kind: 'member', principal: actor }, file);
      return {
        title: doc.title,
        categoryLabel: doc.categoryLabel,
        ocrStatus: doc.file?.ocrStatus ?? 'FAILED',
        expiresOn: doc.expiresOn,
      };
    },
    revealCompanyIdentifiers: (actor: Principal, channel: string) =>
      revealCompanyIdentifiers(prisma, actor, channel),
    // Fase 4E-1: «🌾 Quaderno» in chat, saved by the same service as the dashboard and the app.
    fieldBook: createFieldBookPort(
      prisma,
      new SectorRecordService(prisma, {
        remindNow: (input: { tenantId: string; deadlineId: string }) =>
          complianceService.sendDueReminders(input),
        storage: storageService,
        maxAttachmentBytes: config.ATTACHMENT_MAX_BYTES,
      }),
      // Fase 4E-2: the AI proposes the fields from a sentence or a label (read on the server).
      new FieldBookExtractor({
        llm,
        trace: (record) => tracer.record(record),
        readImage: (content) => defaultDocumentOcrService.readPhoto(content),
      }),
    ),
    memory: conversationMemory,
    practiceService,
    complianceService,
    handleMessage: (input: string, identity: ConversationIdentity) =>
      chatAdapter.answer(input, identity),
    log: logger,
  };

  const whatsappClient =
    config.WHATSAPP_ACCESS_TOKEN && config.WHATSAPP_PHONE_NUMBER_ID
      ? new WhatsAppClient({
          accessToken: config.WHATSAPP_ACCESS_TOKEN,
          phoneNumberId: config.WHATSAPP_PHONE_NUMBER_ID,
          apiVersion: config.WHATSAPP_API_VERSION,
        })
      : null;
  const whatsappChannel = whatsappClient
    ? new WhatsAppChannel(whatsappClient, conversationDeps, logger)
    : null;
  logger.info(
    { enabled: Boolean(whatsappChannel) },
    whatsappChannel ? 'WhatsApp channel enabled' : 'WhatsApp channel disabled (WHATSAPP_* not set)',
  );

  // Upload by email (documenti@): on only when the address, the IMAP server and the authserv-id
  // of the provider are configured.
  const intakeSettings = emailIntakeSettings(config);
  const intake = intakeSettings
    ? {
        settings: intakeSettings,
        mailbox: new ImapMailbox(intakeSettings.imap),
        service: new EmailIntakeService(prisma, {
          documents: documentService,
          principals: createPrismaPrincipalResolver(prisma),
          storage: storageService,
          settings: {
            address: intakeSettings.address,
            authservId: intakeSettings.authservId,
            authSource: intakeSettings.authSource,
            ...(config.WEB_PUBLIC_URL ? { appUrl: `${config.WEB_PUBLIC_URL}/app` } : {}),
          },
        }),
      }
    : null;
  logger.info(
    { enabled: Boolean(intake), host: intakeSettings?.imap.host },
    intake ? 'Email intake enabled' : 'Email intake disabled (EMAIL_INTAKE_* not set)',
  );

  // Upload links: the maker hears by email that files arrived (one notice per batch).
  const uploadLinks = new UploadLinkService(prisma, {
    documents: documentService,
    principals: createPrismaPrincipalResolver(prisma),
    sender: emailSender,
    ...(config.WEB_PUBLIC_URL ? { appUrl: `${config.WEB_PUBLIC_URL}/app` } : {}),
  });

  // Email login (MF6): only where enabled; in production only with SMTP (D11).
  // Telegram Mini App: sessions without email login (no email routes, no console then).
  const loginService =
    config.AUTH_EMAIL_LOGIN || (config.TELEGRAM_MINIAPP && process.env.TELEGRAM_BOT_TOKEN?.trim())
      ? new LoginService(prisma, emailSender, config.AUTH_SECRET, {
          log: logger,
          exposeCodes: config.AUTH_DEV_SHOW_CODE,
          demoLogin: config.DEMO_LOGIN,
          webUrl: config.WEB_PUBLIC_URL,
          platformFactorKey: config.PLATFORM_FACTOR_KEY,
        })
      : undefined;
  // Fase IMP-2: the import of member companies invites by email, so only with email login.
  const memberImportInvitations = config.AUTH_EMAIL_LOGIN ? loginService : undefined;

  // SPE F2b: the excise module registers in the perception engine the fuel invoice, its checks and
  // its suppliers' layouts (ADR-002), before the API and the dispatcher can use them.
  registerExcisePerception();
  // SPE F5b: the agricultural module registers the treatment, from a voice message and a label.
  registerFieldBookPerception();
  // The model that copies the fields; used only by jobs in cloud_eu, for the organizations that
  // turned it on (perception_settings).
  const perceptionCopy = { llm, trace: (record: AITraceRecord) => tracer.record(record) };
  const app = buildServer(config, logger, {
    principals: createPrismaPrincipalResolver(prisma),
    uploadLinks,
    prisma,
    storage: storageService,
    documentService,
    ...(intake ? { emailIntake: intake.service } : {}),
    emailLogin: config.AUTH_EMAIL_LOGIN,
    ...(loginService ? { login: loginService } : {}),
    ...(memberImportInvitations
      ? { memberImport: { emailsPerMinute: config.MEMBER_IMPORT_EMAILS_PER_MINUTE } }
      : {}),
    ...(channelLinks ? { channelLinks } : {}),
    chatInvites,
    perception: {
      copy: perceptionCopy,
      ...(transcribeVoice
        ? {
            voice: perceptionVoice({
              transcribe: transcribeVoice,
              limiter: voiceLimiter,
              model: config.MISTRAL_TRANSCRIBE_MODEL,
            }),
          }
        : {}),
    },
    // Dictation in the Mini App and the dashboard: the same transcription as the chat's voices.
    ...(transcribeVoice
      ? { dictation: { transcribe: transcribeVoice, limiter: voiceLimiter, log: logger } }
      : {}),
    // The assistant of the Telegram Mini App and of the app for the phone: the bot's conversation.
    ...(config.TELEGRAM_MINIAPP || config.MOBILE_DIST_DIR
      ? { appChat: createAppChat(prisma, conversationDeps) }
      : {}),
    practiceService,
    complianceService,
    tracer,
    ...(whatsappChannel && config.WHATSAPP_APP_SECRET && config.WHATSAPP_VERIFY_TOKEN
      ? {
          whatsappWebhook: {
            verifyToken: config.WHATSAPP_VERIFY_TOKEN,
            appSecret: config.WHATSAPP_APP_SECRET,
            onPayload: (payload: unknown) => whatsappChannel.receive(payload),
          },
        }
      : {}),
    interpreterService,
    executorService,
    contextService,
    decisionEngine,
    normalizerService,
  });
  httpServer = app;

  const tgToken = process.env.TELEGRAM_BOT_TOKEN;
  if (tgToken && tgToken.trim().length > 0) {
    const bot = new TelegramBotService(conversationDeps);
    bot.start(tgToken);
  } else {
    logger.info('Telegram bot disabled (TELEGRAM_BOT_TOKEN not set)');
  }

  // HTTP transport is optional during hot-reload/degraded runtime.
  void (async () => {
    await app.ready();
    // Login codes on screen: anyone who reaches the page could log in as anyone invited, so the
    // page is reachable from this PC only, never from the local network.
    const host = config.HOST ?? (config.AUTH_DEV_SHOW_CODE ? '127.0.0.1' : ALL_INTERFACES);
    await listenWithRetry(app.server, config.PORT, host);
    logger.info({ port: config.PORT, host }, 'HTTP server listening');
  })().catch((err) => {
    logger.error({ error: errorLabel(err) }, 'HTTP bind failed (async)');
  });

  // Self-healing: periodically re-check DB and recover runtime mode.
  startDbWatcher(prisma);

  // Durable scheduler and outbox delivery, each on its own interval.
  if (!config.OUTBOX_WEBHOOK_SECRET) {
    logger.warn('OUTBOX_WEBHOOK_SECRET not set: tenant webhooks will be dead-lettered');
  }
  const schedulerService = new SchedulerService(prisma, practiceService, { complianceService });
  const nightlyBackup = createNightlyBackup(config, logger);
  const outboxChannels = {
    ...(tgToken?.trim()
      ? { telegram: createTelegramNotifier(new TelegramClient(tgToken.trim())) }
      : {}),
    ...(config.OUTBOX_WEBHOOK_SECRET
      ? {
          webhook: createWebhookNotifier({
            secret: config.OUTBOX_WEBHOOK_SECRET,
            allowInsecureHttp: config.NODE_ENV !== 'production',
            allowPrivateNetwork: config.NODE_ENV !== 'production',
          }),
        }
      : {}),
    ...(whatsappClient ? { whatsapp: createWhatsAppNotifier(whatsappClient) } : {}),
  };
  // AGX-08 follow-up: reading a document again is slow (OCR): its own dispatcher, so the notices
  // in chat never wait behind it.
  const ocrDispatcher = new OutboxDispatcher(prisma, {
    maxAttempts: Math.min(config.OCR_MAX_ATTEMPTS, config.OUTBOX_MAX_ATTEMPTS),
    log: logger,
    only: true,
    batchSize: 2,
    handlers: [
      new AttachmentOcrHandler(prisma, {
        ocrService: defaultDocumentOcrService,
        storageService,
        maxAttempts: Math.min(config.OCR_MAX_ATTEMPTS, config.OUTBOX_MAX_ATTEMPTS),
      }),
      // Fase 2A: the files of the archive not read on upload.
      new DocumentOcrHandler(prisma, {
        ocrService: defaultDocumentOcrService,
        storageService,
        maxAttempts: Math.min(config.OCR_MAX_ATTEMPTS, config.OUTBOX_MAX_ATTEMPTS),
      }),
    ],
  });
  // SPE F2a (ADR-004): the perception jobs, read one at a time by a dispatcher of their own; only
  // with the API on (no job can be created otherwise).
  const perceptionAttempts = Math.min(config.OCR_MAX_ATTEMPTS, config.OUTBOX_MAX_ATTEMPTS);
  const perceptionDispatcher = config.PERCEPTION_API
    ? new OutboxDispatcher(prisma, {
        maxAttempts: perceptionAttempts,
        log: logger,
        only: true,
        batchSize: 1,
        handlers: [
          new PerceptionJobHandler(prisma, {
            storage: storageService,
            maxAttempts: perceptionAttempts,
            copy: perceptionCopy,
            readers: createPerceptionReaders({
              maxOcrPages: config.PERCEPTION_MAX_PAGES,
              cloudOcr:
                config.PERCEPTION_CLOUD_OCR && config.MISTRAL_API_KEY
                  ? { apiKey: config.MISTRAL_API_KEY, model: config.MISTRAL_OCR_MODEL }
                  : null,
            }),
          }),
        ],
      })
    : null;
  const dispatcher = new OutboxDispatcher(prisma, {
    maxAttempts: config.OUTBOX_MAX_ATTEMPTS,
    log: logger,
    except: [ATTACHMENT_OCR, DOCUMENT_OCR, PERCEPTION_JOB_QUEUED],
    // Fase 2C: notices to people wait for the end of the quiet hours; every send is logged.
    quietHours: quietHoursResolver(prisma),
    sendLog: new NotificationLogService(prisma),
    handlers: [
      // Fase IMP-2: the invitations of the companies created by an import, at a set pace.
      ...(memberImportInvitations
        ? [new MemberImportInvitationHandler(prisma, memberImportInvitations)]
        : []),
      // A3-3: another administrator named from the platform console.
      new AdministratorNamedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/persone` : undefined,
        config.AUTH_EMAIL_LOGIN ? emailSender : undefined,
      ),
      // A3-4: someone of the platform asks to read the company, and what it answered.
      new PlatformAccessHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/accesso-sinfonia` : undefined,
        config.AUTH_EMAIL_LOGIN ? emailSender : undefined,
      ),
      new PracticeExportHandler(prisma, outboxChannels),
      new ComplianceReminderHandler(prisma, outboxChannels),
      // A3 and H10: chat notices of practice states and of assistance requests.
      new PracticeStatusHandler(prisma, outboxChannels),
      new AssistanceRequestedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/assistenza` : undefined,
      ),
      new AssistanceUpdatedHandler(prisma, outboxChannels),
      new GrantExpiringHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/deleghe` : undefined,
      ),
      new PracticeAssignedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      new AttachmentRejectedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      // AGX-08: once a document is read again (by the OCR dispatcher), the sender is told.
      new AttachmentReadHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      new DocumentRequestedHandler(prisma, outboxChannels),
      new DocumentRequestDueHandler(prisma, outboxChannels),
      new DocumentRequestFulfilledHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      new PracticeHolderSetHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      // Fase 2E-2: a monthly quota at 80% or 100%.
      new UsageQuotaHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/attivita/consumi` : undefined,
      ),
      // Fase 7A-1: a call for grants that may suit the company, once per call.
      new GrantCallPublishedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/bandi` : undefined,
      ),
      // Fase 7A-2a: an application for a grant changed state by someone else than an administrator.
      new GrantApplicationStateHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/bandi` : undefined,
      ),
      // Fase 5C: the checklist of a CAP campaign changed with the rules.
      new PacChecklistChangedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/campagne-pac` : undefined,
      ),
      // Fase 5E-2: the requests on a CAP campaign, their dates and the answers.
      new PacRequestOpenedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/campagne-pac` : undefined,
      ),
      new PacRequestDueHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/campagne-pac` : undefined,
      ),
      new PacRequestAnsweredHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      // Fase 5F-2B: the anomaly cases of a CAP campaign.
      new PacCaseOpenedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/campagne-pac` : undefined,
      ),
      new PacCaseAssignedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/campagne-pac` : undefined,
      ),
      new PacCaseClosedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      new PacCaseClosedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
        true,
      ),
      // Fase ART-A5: the notices of the excise refund (invoices to review, km and vehicles).
      ...[ExciseInvoicesToReviewHandler, ExciseKmRequestHandler].map(
        (Handler) =>
          new Handler(prisma, outboxChannels, {
            ...(config.WEB_PUBLIC_URL ? { appUrl: `${config.WEB_PUBLIC_URL}/app` } : {}),
            ...(config.TELEGRAM_MINIAPP && config.WEB_PUBLIC_URL?.startsWith('https://')
              ? { miniAppUrl: `${config.WEB_PUBLIC_URL}/app/tg` }
              : {}),
          }),
      ),
      // Fase 7C-2: HACCP non-conformities and readings missed; 7C-3b-1: withdrawals and recalls.
      ...[
        FoodNcOpenedHandler,
        FoodNcClosedHandler,
        FoodReadingsMissedHandler,
        FoodRecallOpenedHandler,
        FoodRecallClosedHandler,
      ].map(
        (Handler) =>
          new Handler(
            prisma,
            outboxChannels,
            config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app/haccp` : undefined,
          ),
      ),
      // Fase 2D: communications of networks to their companies, and the answers.
      new CommunicationSentHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
      new CommunicationRepliedHandler(
        prisma,
        outboxChannels,
        config.WEB_PUBLIC_URL ? `${config.WEB_PUBLIC_URL}/app` : undefined,
      ),
    ],
  });
  startBackgroundWorkers(
    [
      {
        name: 'scheduler',
        intervalMs: config.SCHEDULER_INTERVAL_MS,
        run: () => schedulerService.tick(),
      },
      ...(config.DEMO_ACCESS
        ? [
            {
              name: 'demo-expiry',
              intervalMs: 60 * 60_000,
              run: async () => ({ deleted: await expireDemoAccounts(prisma, storageService) }),
            },
          ]
        : []),
      {
        name: 'ai-trace-retention',
        intervalMs: 60 * 60_000,
        run: async () => ({
          deleted: await aiTraceRepository.deleteOlderThan(
            new Date(Date.now() - config.AI_TRACE_RETENTION_DAYS * 86_400_000),
          ),
        }),
      },
      {
        name: 'notification-log-retention',
        intervalMs: 60 * 60_000,
        run: async () => ({
          deleted: await deleteNotificationLogBefore(
            prisma,
            new Date(Date.now() - config.NOTIFICATION_LOG_RETENTION_DAYS * 86_400_000),
          ),
        }),
      },
      // SPE F8a: the files of the perception jobs, also with PERCEPTION_API turned off since.
      {
        name: 'perception-retention',
        intervalMs: 60 * 60_000,
        run: () => deleteExpiredMedia(prisma, storageService),
      },
      {
        name: 'outbox',
        intervalMs: config.OUTBOX_DISPATCH_INTERVAL_MS,
        run: () => dispatcher.dispatchOnce(),
      },
      {
        name: 'outbox-ocr',
        intervalMs: config.OUTBOX_DISPATCH_INTERVAL_MS,
        run: () => ocrDispatcher.dispatchOnce(),
      },
      ...(perceptionDispatcher
        ? [
            {
              name: 'outbox-perception',
              intervalMs: config.OUTBOX_DISPATCH_INTERVAL_MS,
              run: () => perceptionDispatcher.dispatchOnce(),
            },
          ]
        : []),
      ...(nightlyBackup
        ? [{ name: 'nightly-backup', intervalMs: 5 * 60_000, run: () => nightlyBackup.tick() }]
        : []),
      ...(intake
        ? [
            {
              name: 'email-intake',
              intervalMs: intake.settings.intervalMs,
              // One reader at a time, even with several instances.
              run: async () => {
                const done = await new SchedulerRepository(prisma).withAdvisoryLock(
                  'email-intake',
                  async () => {
                    const round = await readMailbox(
                      intake.mailbox,
                      intake.service,
                      emailSender,
                      logger,
                    );
                    return { ...round, expired: await intake.service.expire() };
                  },
                  { timeoutMs: Math.max(60_000, intake.settings.intervalMs - 10_000) },
                );
                return done.result ?? { skipped: 1 };
              },
            },
          ]
        : []),
    ],
    logger,
  );
}

/** B4: the nightly encrypted backup, when BACKUP_NIGHTLY_AT is set (checked at start). */
function createNightlyBackup(config: AppConfig, logger: AppLogger): NightlyBackup | null {
  if (!config.BACKUP_NIGHTLY_AT || !config.BACKUP_DIR || !config.BACKUP_KEY) return null;
  const sourceUrl = config.BACKUP_SOURCE_URL ?? config.DATABASE_URL;
  const nightly = registerNightlyBackup(
    new NightlyBackup({
      at: config.BACKUP_NIGHTLY_AT,
      keep: config.BACKUP_KEEP,
      database: databaseName(sourceUrl),
      backup: {
        sourceUrl,
        key: parseBackupKey(config.BACKUP_KEY),
        backupDir: path.resolve(config.BACKUP_DIR),
        storageDir:
          config.STORAGE_DRIVER === 'local'
            ? path.resolve(config.STORAGE_LOCAL_DIR ?? path.join('.runtime', 'storage'))
            : null,
      },
      log: logger,
    }),
  );
  logger.info(
    { at: config.BACKUP_NIGHTLY_AT, keep: config.BACKUP_KEEP },
    'Nightly backup scheduled',
  );
  return nightly;
}

main().catch((err: unknown) => {
  // Fail fast. In enterprise environments, a partial boot is worse than a crash.
  log.fatal({ error: errorLabel(err) }, 'SinfonIA failed to start');
  process.exitCode = 1;
});
