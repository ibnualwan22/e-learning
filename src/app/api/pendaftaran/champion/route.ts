import { NextResponse } from "next/server";
import path from "path";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/rateLimit";
import {
  validatePendaftaran,
  normalizeWhatsapp,
  hashPassword,
  isPendaftaranRateLimited,
  recordPendaftaranAttempt,
} from "@/lib/pendaftaran";
import {
  uploadPaymentProof,
  deletePaymentProof,
} from "@/lib/cloudinary";

// TOAFL Fase 3 — pendaftaran Champion: berbayar, bukti bayar wajib,
// status awal PENDING sampai admin memverifikasi di meja verifikasi.
//
// REVISI ARAH (user, 22 Nov): bukti bayar TIDAK disimpan lokal di VPS —
// diunggah ke Cloudinary (folder e-learning/payment-proofs, cloud milik
// user). `Registration.paymentProofUrl` menyimpan secure_url hasil upload.
// URL Cloudinary hanya bisa dibuka bila tahu alamat lengkapnya (public_id
// acak); tautan pratinjau di meja verifikasi tetap lewat API admin
// ber-guard (src/app/api/admin/verifikasi/bukti/[id]/route.ts).
//
// REVISI (user, 9 Des): dokumen identitas (KTP / KTM / Kartu Pelajar)
// wajib diunggah juga. Diunggah ke Cloudinary di FOLDER YANG SAMA dengan
// bukti bayar (campur saja); `Registration.identityProofUrl` menyimpan
// secure_url-nya. Pendaftar lama tidak punya kolom ini (NULL) — dibiarkan.
//
// REVISI (user, 9 Des): pilihan level di form DIHAPUS. Level tidak lagi
// dikirim dari form; API memakai satu-satunya level aktif (saat ini
// Level 1 Mubtadi'). Bila 0 atau >1 level aktif, pendaftaran ditolak
// dengan pesan jelas — jangan diam-diam memilih salah satu.
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".pdf"]);
const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

export async function POST(req: Request) {
  const ip = getClientIp(req);
  if (isPendaftaranRateLimited(ip)) {
    return NextResponse.json(
      {
        error:
          "Terlalu banyak percobaan pendaftaran dari jaringan ini. Coba lagi dalam 15 menit.",
      },
      { status: 429 }
    );
  }
  recordPendaftaranAttempt(ip);

  let uploaded: { publicId: string; resourceType: string }[] = [];

  // Validasi satu file upload (bukti bayar / dokumen identitas): wajib,
  // format JPG/PNG/WebP/PDF, maks 5 MB. Mengembalikan File bila lolos
  // atau Response error bila tidak.
  function validateUpload(
    file: FormDataEntryValue | null,
    label: string
  ): File | NextResponse {
    if (!file || typeof file === "string") {
      return NextResponse.json(
        { error: `${label} wajib diunggah` },
        { status: 400 }
      );
    }
    const ext = path.extname(file.name || "").toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      return NextResponse.json(
        {
          error: `Format ${label.toLowerCase()} tidak didukung (JPG, PNG, WebP, PDF)`,
        },
        { status: 400 }
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json(
        { error: `Ukuran ${label.toLowerCase()} maksimal 5 MB` },
        { status: 400 }
      );
    }
    return file;
  }

  try {
    const form = await req.formData();

    // Level TIDAK lagi dipilih di form (dihapus 9 Des) — API memakai
    // satu-satunya level aktif. Query ini sekaligus validasi bahwa level
    // yang dipakai ada dan aktif. Bila 0 atau >1 level aktif, tolak
    // dengan pesan jelas; jangan diam-diam memilih salah satu.
    const activeLevels = await prisma.level.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { order: "asc" },
    });
    if (activeLevels.length === 0) {
      return NextResponse.json(
        {
          error:
            "Pendaftaran belum dibuka: tidak ada level aktif. Hubungi admin.",
        },
        { status: 400 }
      );
    }
    if (activeLevels.length > 1) {
      return NextResponse.json(
        {
          error:
            "Pendaftaran belum bisa diproses: ada lebih dari satu level aktif. Hubungi admin.",
        },
        { status: 400 }
      );
    }
    const level = activeLevels[0];
    const input = {
      username: String(form.get("username") ?? ""),
      password: String(form.get("password") ?? ""),
      confirmPassword: String(form.get("confirmPassword") ?? ""),
      name: String(form.get("name") ?? ""),
      institution: String(form.get("institution") ?? ""),
      email: String(form.get("email") ?? ""),
      whatsapp: String(form.get("whatsapp") ?? ""),
      levelId: level.id, // dari level aktif (resolved di atas), bukan dari form
    };

    const validationError = validatePendaftaran(input);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }

    const bukti = validateUpload(form.get("bukti"), "Bukti pembayaran");
    if (bukti instanceof NextResponse) return bukti;
    const identitas = validateUpload(
      form.get("identitas"),
      "KTP / KTM / Kartu Pelajar"
    );
    if (identitas instanceof NextResponse) return identitas;

    const username = input.username.trim();
    const email = input.email.trim().toLowerCase();
    const whatsapp = normalizeWhatsapp(input.whatsapp);

    // Satu orang satu akun: username, email, dan no WA semuanya unik.
    const [byUsername, byEmail, byWhatsapp] = await Promise.all([
      prisma.user.findUnique({ where: { username } }),
      prisma.user.findUnique({ where: { email } }),
      prisma.user.findUnique({ where: { whatsapp } }),
    ]);
    if (byUsername) {
      return NextResponse.json(
        {
          error:
            "Username sudah dipakai. Silakan login dengan akun tersebut atau pilih username lain.",
        },
        { status: 400 }
      );
    }
    if (byEmail) {
      return NextResponse.json(
        {
          error:
            "Email sudah terdaftar. Silakan login dengan akun tersebut atau pakai email lain.",
        },
        { status: 400 }
      );
    }
    if (byWhatsapp) {
      return NextResponse.json(
        {
          error:
            "Nomor WA sudah terdaftar. Silakan login dengan akun tersebut atau pakai nomor lain.",
        },
        { status: 400 }
      );
    }

    // Unggah bukti bayar + dokumen identitas ke Cloudinary dulu (folder
    // yang sama), baru tulis DB. Bila DB gagal, aset yang sudah terunggah
    // dihapus lagi supaya tidak ada file yatim.
    async function uploadOne(file: File, fallbackName: string) {
      const ext = path.extname(file.name || "").toLowerCase();
      const buffer = Buffer.from(await file.arrayBuffer());
      const upload = await uploadPaymentProof(
        buffer,
        file.name || `${fallbackName}${ext}`,
        MIME_BY_EXT[ext] || "application/octet-stream"
      );
      uploaded.push({
        publicId: upload.publicId,
        resourceType: upload.resourceType,
      });
      return upload.secureUrl;
    }

    const paymentProofUrl = await uploadOne(bukti, "bukti");
    const identityProofUrl = await uploadOne(identitas, "identitas");

    const passwordHash = await hashPassword(input.password);

    // User + Registration dibuat atomik supaya tidak ada akun yatim.
    const { user } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          username,
          name: input.name.trim(),
          passwordHash,
          role: "PARTICIPANT",
          institution: input.institution.trim(),
          email,
          whatsapp,
          phone: whatsapp,
        },
      });
      await tx.registration.create({
        data: {
          userId: user.id,
          mode: "CHAMPION",
          levelId: level.id,
          status: "PENDING",
          paymentProofUrl,
          identityProofUrl,
        },
      });
      return { user };
    });

    return NextResponse.json({
      ok: true,
      status: "PENDING",
      username: user.username,
    });
  } catch (error: unknown) {
    // Bila DB gagal sesudah upload, bersihkan semua aset di Cloudinary.
    for (const item of uploaded) {
      await deletePaymentProof(item.publicId, item.resourceType).catch(
        () => {}
      );
    }
    // Balapan dua pendaftaran bersamaan: tangkap konflik unik Prisma
    // dan ubah jadi pesan yang bisa dipahami pendaftar.
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        {
          error:
            "Username, email, atau nomor WA sudah terdaftar. Silakan login atau pakai data lain.",
        },
        { status: 400 }
      );
    }
    // Gagal upload Cloudinary (termasuk env belum diset) juga sampai
    // sini sebagai Error biasa — pesannya sudah ramah pendaftar.
    if (error instanceof Error) {
      console.error("Pendaftaran champion error:", error.message);
      return NextResponse.json(
        { error: "Gagal mendaftar, silakan coba lagi" },
        { status: 500 }
      );
    }
    console.error("Pendaftaran champion error:", error);
    return NextResponse.json(
      { error: "Gagal mendaftar, silakan coba lagi" },
      { status: 500 }
    );
  }
}
