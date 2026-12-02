-- Toggle tampilkan kunci jawaban & pembahasan di halaman hasil ujian.
-- Default false agar peserta yang selesai lebih awal tidak langsung melihat
-- kunci jawaban sebelum admin mengaktifkannya via toggle di halaman Exam.
ALTER TABLE "Exam" ADD COLUMN IF NOT EXISTS "showAnswerKey" BOOLEAN NOT NULL DEFAULT false;
