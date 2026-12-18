-- CreateEnum
CREATE TYPE "MemberImportEmail" AS ENUM ('NONE', 'QUEUED', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "member_import" (
    "id" UUID NOT NULL,
    "manager_org_id" UUID NOT NULL,
    "created_by" UUID,
    "file_name" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "rows" INTEGER NOT NULL,
    "created" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_import_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "member_import_company" (
    "id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "manager_org_id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "line" INTEGER NOT NULL,
    "created" BOOLEAN NOT NULL,
    "email" TEXT,
    "email_status" "MemberImportEmail" NOT NULL DEFAULT 'NONE',
    "email_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_import_company_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "member_import_manager_org_id_created_at_idx" ON "member_import"("manager_org_id", "created_at");

-- CreateIndex
CREATE INDEX "member_import_company_import_id_idx" ON "member_import_company"("import_id");

-- CreateIndex
CREATE INDEX "member_import_company_org_id_idx" ON "member_import_company"("org_id");

-- CreateIndex
CREATE UNIQUE INDEX "member_import_company_manager_org_id_org_id_key" ON "member_import_company"("manager_org_id", "org_id");

-- CreateIndex
CREATE INDEX "tenant_vat_number_idx" ON "tenant"("vat_number");

-- AddForeignKey
ALTER TABLE "member_import" ADD CONSTRAINT "member_import_manager_org_id_fkey" FOREIGN KEY ("manager_org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_import_company" ADD CONSTRAINT "member_import_company_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "member_import"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_import_company" ADD CONSTRAINT "member_import_company_manager_org_id_fkey" FOREIGN KEY ("manager_org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_import_company" ADD CONSTRAINT "member_import_company_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
