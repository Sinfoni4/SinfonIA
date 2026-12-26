/** Contratti minimi per la Home dimostrativa. Nessuna logica di business. */

export type OrganizationSummary = {
  orgId: string;
  name: string;
};

export type HomeReminder = {
  id: string;
  label: string;
};

export type HomePayload = {
  organization: OrganizationSummary;
  reminders: HomeReminder[];
};

export type { ActivityPayload } from './activity';
