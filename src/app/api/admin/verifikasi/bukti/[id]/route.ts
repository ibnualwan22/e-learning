import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

// TOAFL Fase 3 (revisi arah: Cloudinary) — menyajikan bukti bayar HANYA
// untuk admin yang login. Bukti disimpan di Cloudinary (folder
// e-learning/payment-proofs, public_id acak); route ini memverifikasi
// sesi ADMIN lalu mengarahkan (redirect) ke secure_url Cloudinary.
// Tanpa login admin, route ini menolak (403) — URL Cloudinary tidak
// pernah ditulis langsung di halaman mana pun.
//
// REVISI (user, 9 Des): `?doc=identitas` menyajikan dokumen identitas
// (KTP / KTM / Kartu Pelajar) pendaftar yang sama; tanpa param tetap
// menyajikan bukti bayar (kompatibel dengan tautan lama).
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session || session.role !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 403 });
  }

  const { id } = await params;
  const doc = new URL(req.url).searchParams.get("doc");
  const isIdentitas = doc === "identitas";
  const registration = await prisma.registration.findUnique({
    where: { id },
    select: { paymentProofUrl: true, identityProofUrl: true },
  });
  const url = isIdentitas
    ? registration?.identityProofUrl
    : registration?.paymentProofUrl;
  if (!url) {
    return NextResponse.json(
      { error: isIdentitas ? "Dokumen identitas tidak ditemukan" : "Bukti tidak ditemukan" },
      { status: 404 }
    );
  }
  // Hanya URL Cloudinary yang dilayani. Format lama (nama file lokal)
  // sudah tidak dipakai lagi sejak revisi arah 22 Nov — tidak ada data
  // produksi yang memakainya.
  if (!url.startsWith("https://res.cloudinary.com/")) {
    return NextResponse.json(
      { error: "Bukti tidak ditemukan" },
      { status: 404 }
    );
  }

  return NextResponse.redirect(url);
}
