-- Fase 2C-2: reminder days chosen by the organization, «solleciti» for deadlines still open,
-- operators reminded on request, and the chat a person prefers for automatic notices.
-- Additions only. Existing organizations keep today's reminders (30, 15, 7, 1 days); their
-- «solleciti» start from the day of this migration, so old open deadlines get none.

-- CreateEnum
CREATE TYPE "NoticeChannel" AS ENUM ('ALL', 'TELEGRAM', 'WHATSAPP');

-- AlterTable
ALTER TABLE "tenant" ADD COLUMN     "overdue_reminder_days" INTEGER[] DEFAULT ARRAY[7]::INTEGER[],
ADD COLUMN     "overdue_reminders_from" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "remind_operators" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reminder_days" INTEGER[] DEFAULT ARRAY[30, 15, 7, 1]::INTEGER[];

-- AlterTable
ALTER TABLE "user" ADD COLUMN     "notice_channel" "NoticeChannel" NOT NULL DEFAULT 'ALL';
