-- Fase 5F-1 (PAC-08): the metadata read from a photo when it enters the archive (the file is never
-- changed), a reference point for each plot and the distance from it beyond which a photo is
-- «lontana dall'appezzamento».
ALTER TABLE "company_document_version" ADD COLUMN "image_meta" JSONB;

ALTER TABLE "field_plot" ADD COLUMN "ref_lat" DOUBLE PRECISION,
ADD COLUMN "ref_lon" DOUBLE PRECISION;

ALTER TABLE "tenant" ADD COLUMN "photo_distance_m" INTEGER NOT NULL DEFAULT 300;
