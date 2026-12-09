-- TOAFL Champion: kolom dokumen identitas (KTP / KTM / Kartu Pelajar).
-- BELUM dijalankan ke DB live (toafl-db) — jalankan saat deploy:
--   psql "$DATABASE_URL" -f prisma/migrations-manual/20261209_add_identity_proof_url.sql
-- atau via container: docker exec -i toafl-db psql -U toafl -d toafl < <file>
-- Kolom nullable: pendaftar lama tetap valid (identityProofUrl NULL).
ALTER TABLE "Registration" ADD COLUMN IF NOT EXISTS "identityProofUrl" TEXT;
