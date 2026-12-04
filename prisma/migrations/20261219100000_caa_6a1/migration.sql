-- Fase 6A-1: the CAA (centro di assistenza agricola) as an organization of its own type. It works
-- on the companies only through the delegations they give it; the type grants nothing by itself.
ALTER TYPE "OrganizationType" ADD VALUE IF NOT EXISTS 'CAA';
