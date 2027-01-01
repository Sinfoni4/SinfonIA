import { z } from 'zod';

import {
  ExecutorValidationError,
  ExecutionGuardError,
  UnsupportedActionError,
  WorkflowStateError,
} from '../../../ai/execution/executor.types.js';
import {
  InterpreterError,
  InvalidAIOutputError,
} from '../../../ai/interpreter/interpreter.types.js';
import { NormalizationValidationError } from '../../../ai/normalization/normalizer.service.js';
import { PerceptionError } from '../../../ai/perception/errors.js';
import { LLMDisabledError } from '../../../ai/providers/disabled.provider.js';
import { OpenAIProviderError } from '../../../ai/providers/openai.provider.js';
import { ValidationError } from '../../../ai/validation/validation.errors.js';
import { AssistanceError } from '../../../core/assistance/assistance.service.js';
import { PermissionDeniedError } from '../../../core/authz/authorization.service.js';
import { CustomRoleError } from '../../../core/authz/custom-roles.service.js';
import { PlatformAccessError, PlatformForbiddenError } from '../../../core/authz/platform.js';
import { CallError } from '../../../core/calls/call-content.js';
import { CommunicationError } from '../../../core/communications/communication.service.js';
import { DelegationError } from '../../../core/delegation/delegation.service.js';
import {
  CompanyDocumentError,
  DuplicateDocumentError,
} from '../../../core/documents/company-document.service.js';
import { EmailIntakeError } from '../../../core/email-intake/email-intake.service.js';
import { ExciseError } from '../../../core/excise/excise-rates.js';
import { FeatureDisabledError } from '../../../core/features/features.js';
import { ProductError } from '../../../core/field-book/products.js';
import { FoodSafetyError } from '../../../core/food-safety/food-safety.service.js';
import { ChannelLinkError } from '../../../core/identity/channel-link.service.js';
import { ChatInviteError } from '../../../core/identity/chat-invite.service.js';
import { InvitationError, LoginError } from '../../../core/identity/login.service.js';
import { MemberAccessError } from '../../../core/identity/member-access.service.js';
import { LastAdminError } from '../../../core/identity/revocation.service.js';
import { SecondFactorError } from '../../../core/identity/second-factor.service.js';
import { TelegramWebAppError } from '../../../core/identity/telegram-webapp.js';
import {
  AttachmentRejectedError,
  ComplianceValidationError,
  ConcurrencyError,
  DuplicateAttachmentError,
  InvalidStateTransitionError,
} from '../../../core/index.js';
import { AreaError } from '../../../core/land/land-units.js';
import { LandError } from '../../../core/land/land.service.js';
import { NetworkError } from '../../../core/network/network.service.js';
import { CompanyIdentifiersError } from '../../../core/organization/company-identifiers.js';
import { CompanyProfileError } from '../../../core/organization/company-profile.service.js';
import { AppearanceRejectedError } from '../../../core/organization/organization-appearance.js';
import { LogoRejectedError } from '../../../core/organization/organization-logo.js';
import { OrganizationSettingsError } from '../../../core/organization/organization-settings.service.js';
import { OwnFeatureError } from '../../../core/organization/own-features.service.js';
import { PacError } from '../../../core/pac/pac-interventions.js';
import { PacRuleError } from '../../../core/pac/pac-rule-engine.js';
import { PlatformActionError } from '../../../core/platform/platform.service.js';
import { PlatformAccessRequestError } from '../../../core/platform-access/platform-access.service.js';
import { AttachmentValidationError } from '../../../core/practice/attachment-validation.js';
import { RejectionError } from '../../../core/practice/document-checklist.js';
import { DocumentRequestError } from '../../../core/practice/document-request.js';
import { AssignmentError } from '../../../core/practice/practice-assignment.js';
import { PracticeCommentError } from '../../../core/practice/practice-comment.service.js';
import { HolderError } from '../../../core/practice/practice-holder.js';
import { PracticeModuleError } from '../../../core/practice/practice-module.js';
import { SectorRecordError } from '../../../core/sector/sector-records.service.js';
import { UploadLinkError } from '../../../core/upload-links/upload-link.service.js';
import { UsageQuotaError } from '../../../core/usage/usage-quotas.js';
import { UsageReversalError } from '../../../core/usage/usage.service.js';
import { VoiceInputError } from '../../../core/voice/voice-input.js';
import { WasteError } from '../../../core/waste/waste.service.js';
import { WineryError } from '../../../core/winery/winery.service.js';
import { NotFoundError, UnauthorizedTenantAccessError } from '../../../data/errors/errors.js';
import { AuthError } from '../auth/auth.errors.js';

export type NormalizedError = { statusCode: number; code: string; message: string };

type ErrorLog = { error: (obj: unknown, msg: string) => void };

/**
 * The answer to an error. With the log of the request, an error nobody foresaw is written there:
 * the person only reads «Internal server error», so without it nothing would tell what happened.
 */
export function mapErrorToHttp(err: unknown, log?: ErrorLog): NormalizedError {
  const mapped = normalize(err);
  if (mapped.code === 'INTERNAL_ERROR') log?.error({ err }, 'Unexpected error');
  return mapped;
}

function normalize(err: unknown): NormalizedError {
  if (err instanceof AuthError) {
    return { statusCode: err.statusCode, code: err.code, message: err.message };
  }
  if (err instanceof FeatureDisabledError) {
    return {
      statusCode: 403,
      code: 'FEATURE_DISABLED',
      message: "Questa funzione non è attiva per l'organizzazione",
    };
  }
  if (err instanceof PermissionDeniedError) {
    return { statusCode: 403, code: 'FORBIDDEN', message: 'Insufficient role for this operation' };
  }
  if (
    err instanceof LastAdminError ||
    err instanceof CustomRoleError ||
    err instanceof MemberAccessError ||
    err instanceof LoginError ||
    err instanceof ChannelLinkError ||
    err instanceof ChatInviteError ||
    err instanceof TelegramWebAppError ||
    err instanceof InvitationError ||
    err instanceof OrganizationSettingsError ||
    err instanceof CompanyIdentifiersError ||
    err instanceof LogoRejectedError ||
    err instanceof AppearanceRejectedError ||
    err instanceof PlatformAccessError ||
    err instanceof SecondFactorError ||
    err instanceof PlatformForbiddenError ||
    err instanceof PlatformActionError ||
    err instanceof PlatformAccessRequestError ||
    err instanceof AttachmentValidationError ||
    err instanceof AssistanceError ||
    err instanceof AssignmentError ||
    err instanceof HolderError ||
    err instanceof RejectionError ||
    err instanceof DocumentRequestError ||
    err instanceof PracticeCommentError ||
    err instanceof UsageReversalError ||
    err instanceof UsageQuotaError ||
    err instanceof PracticeModuleError ||
    err instanceof NetworkError ||
    err instanceof CommunicationError ||
    err instanceof LandError ||
    err instanceof PacError ||
    err instanceof PacRuleError ||
    err instanceof CallError ||
    err instanceof WasteError ||
    err instanceof ExciseError ||
    err instanceof FoodSafetyError ||
    err instanceof WineryError ||
    err instanceof ProductError ||
    err instanceof AreaError ||
    err instanceof DelegationError ||
    err instanceof SectorRecordError ||
    err instanceof CompanyProfileError ||
    err instanceof OwnFeatureError ||
    err instanceof CompanyDocumentError ||
    err instanceof DuplicateDocumentError ||
    err instanceof EmailIntakeError ||
    err instanceof UploadLinkError ||
    err instanceof VoiceInputError ||
    err instanceof PerceptionError
  ) {
    return { statusCode: err.statusCode, code: err.code, message: err.message };
  }
  if (err instanceof ComplianceValidationError) {
    return { statusCode: err.statusCode, code: err.code, message: err.message };
  }
  if (err instanceof AttachmentRejectedError || err instanceof DuplicateAttachmentError) {
    return { statusCode: err.statusCode, code: err.code, message: err.message };
  }
  if (err instanceof LLMDisabledError) {
    return { statusCode: 503, code: 'LLM_DISABLED', message: err.message };
  }
  if (err instanceof UnauthorizedTenantAccessError) {
    return { statusCode: 404, code: 'NOT_FOUND', message: 'Resource not found' };
  }
  if (err instanceof InvalidStateTransitionError) {
    return { statusCode: 400, code: 'INVALID_STATE_TRANSITION', message: err.message };
  }
  if (err instanceof ConcurrencyError) {
    return { statusCode: 409, code: 'CONCURRENCY_CONFLICT', message: err.message };
  }
  if (err instanceof NotFoundError) {
    return { statusCode: 404, code: 'NOT_FOUND', message: err.message };
  }
  if (err instanceof InterpreterError) {
    return { statusCode: 400, code: 'INTERPRETER_ERROR', message: err.message };
  }
  if (err instanceof InvalidAIOutputError) {
    return { statusCode: 422, code: 'INVALID_AI_OUTPUT', message: err.message };
  }
  if (err instanceof ExecutorValidationError) {
    return { statusCode: 400, code: 'VALIDATION_ERROR', message: err.message };
  }
  if (err instanceof ValidationError) {
    return { statusCode: 400, code: err.code, message: err.message };
  }
  if (err instanceof NormalizationValidationError) {
    return { statusCode: 400, code: 'VALIDATION_ERROR', message: err.message };
  }
  if (err instanceof UnsupportedActionError) {
    return { statusCode: 400, code: 'UNSUPPORTED_ACTION', message: err.message };
  }
  if (err instanceof WorkflowStateError) {
    return { statusCode: 409, code: 'EXECUTION_ERROR', message: err.message };
  }
  if (err instanceof ExecutionGuardError) {
    return { statusCode: 500, code: 'EXECUTION_ERROR', message: err.message };
  }
  if (err instanceof z.ZodError) {
    const msg = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    return { statusCode: 400, code: 'VALIDATION_ERROR', message: msg };
  }
  if (err instanceof OpenAIProviderError) {
    const code = err.statusCode === 429 ? 'RATE_LIMIT' : 'LLM_UNAVAILABLE';
    return { statusCode: err.statusCode ?? 502, code, message: err.message };
  }

  // Fastify's own refusals: a body too large or not JSON, an unknown content type.
  if (err instanceof Error && 'code' in err && 'statusCode' in err) {
    const { code, statusCode } = err;
    if (
      typeof code === 'string' &&
      code.startsWith('FST_') &&
      typeof statusCode === 'number' &&
      statusCode >= 400 &&
      statusCode < 500
    ) {
      return { statusCode, code, message: err.message };
    }
  }

  return { statusCode: 500, code: 'INTERNAL_ERROR', message: 'Internal server error' };
}
