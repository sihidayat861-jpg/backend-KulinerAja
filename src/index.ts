import express, { type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import jwt from "jsonwebtoken";
import pool from "./db";
import type { ResultSetHeader } from "mysql2";
import { penjualOnly, authOnly } from "./authmiddleware";
import "dotenv/config";
import multer from "multer";
import { v2 as cloudinary } from "cloudinary";

const app = express();
app.use(express.json());

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 }, // maks 2 MB
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("File harus berupa gambar"));
    }
    cb(null, true);
  },
});

// Middleware upload yang selalu membalas JSON saat error
function uploadFoto(req: Request, res: Response, next: NextFunction) {
  upload.single("foto")(req, res, (err: any) => {
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === "LIMIT_FILE_SIZE"
          ? "Ukuran foto maksimal 2 MB"
          : err.message;
      return res.status(400).json({ message: msg });
    }
    if (err) {
      return res.status(400).json({ message: err.message });
    }
    next();
  });
}

function uploadKeCloudinary(buffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: "kuliner/toko" },
      (err, result) => {
        if (err || !result) return reject(err);
        resolve(result.secure_url);
      },
    );
    stream.end(buffer);
  });
}

// ================= SCHEMA =================
const registerSchema = z.object({
  nama: z.string().min(3),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(["penjual", "pembeli"]).default("pembeli"),
});

const tambahtokoSchema = z.object({
  nama_toko: z.string().max(50),
  deskripsi_toko: z.string().max(100),
  alamat_toko: z.string().max(30),
});

const produkSchema = z.object({
  nama_produk: z.string().min(1).max(100),
  deskripsi_produk: z.string().max(255),
  harga: z.number().int().nonnegative(),
  jenis: z.string().max(50),
  stok: z.number().int().nonnegative(),
});

const pesananSchema = z.object({
  id_produk: z.number().int().positive(),
  jumlah: z.number().int().positive(),
  metode: z.enum(["COD", "Transfer", "E-Wallet"]),
});

// ================= HEALTH CHECK =================
app.get("/", (_req: Request, res: Response) => {
  res.json({ message: "API KulinerAja berjalan" });
});

app.get("/api/health", async (_req: Request, res: Response) => {
  try {
    await pool.query("SELECT 1");
    res.json({ message: "Server dan database OK" });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ message: "Database error", kode: err.code });
  }
});

// ================= AUTH =================
app.post("/api/register", async (req: Request, res: Response) => {
  const result = registerSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({ message: "Data tidak valid" });
  }

  try {
    const { nama, email, password, role } = result.data;

    const [insert] = await pool.query<ResultSetHeader>(
      "INSERT INTO users (nama, email, password, role) VALUES (?, ?, ?, ?)",
      [nama, email, password, role],
    );

    const token = jwt.sign(
      { id: insert.insertId, email, role },
      "super-secret",
      { expiresIn: "1h" },
    );

    return res.status(201).json({ message: "Register berhasil", token, role });
  } catch (err: any) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ message: "Email sudah terdaftar" });
    }
    console.error(err);
    return res.status(500).json({ message: "Gagal menyimpan data" });
  }
});

app.post("/api/login", async (req: Request, res: Response) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: "Email dan password wajib diisi" });
  }

  try {
    const [users]: any = await pool.execute(
      "SELECT * FROM users WHERE email = ?",
      [email],
    );

    const user = users[0];

    if (!user || user.password !== password) {
      return res.status(400).json({ message: "Email atau password salah" });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      "super-secret",
      { expiresIn: "1h" },
    );

    res.status(200).json({
      message: "Login success",
      token: token,
      role: user.role,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// ================= TOKO =================
app.post(
  "/api/tambahtoko",
  penjualOnly,
  uploadFoto,
  async (req: Request, res: Response) => {
    const result = tambahtokoSchema.safeParse(req.body);

    if (!result.success) {
      return res.status(400).json({
        message: "Data tidak valid",
        errors: z.flattenError(result.error).fieldErrors,
      });
    }

    try {
      const userId = (req as any).user.id;
      const { nama_toko, deskripsi_toko, alamat_toko } = result.data;

      let fotoUrl: string | null = null;
      if (req.file) {
        fotoUrl = await uploadKeCloudinary(req.file.buffer);
      }

      await pool.query(
        "INSERT INTO tambahtoko(nama_toko, deskripsi_toko, alamat_toko, foto_toko, id_penjual) VALUES (?, ?, ?, ?, ?)",
        [nama_toko, deskripsi_toko, alamat_toko, fotoUrl, userId],
      );

      res.status(201).json({
        message: "berhasil membuat toko!",
        data: { nama_toko, deskripsi_toko, alamat_toko, foto_toko: fotoUrl },
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Gagal menyimpan data" });
    }
  },
);

// Daftar semua toko (pembeli & penjual)
app.get("/api/toko", authOnly, async (_req: Request, res: Response) => {
  try {
    const [rows]: any = await pool.execute(
      `SELECT id, nama_toko, deskripsi_toko, alamat_toko, foto_toko, id_penjual
       FROM tambahtoko
       ORDER BY id DESC`,
    );

    res.status(200).json({ message: "Berhasil mengambil toko", data: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// Toko milik penjual yang sedang login
app.get("/api/toko/saya", penjualOnly, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;

    const [rows]: any = await pool.execute(
      `SELECT id, nama_toko, deskripsi_toko, alamat_toko, foto_toko
       FROM tambahtoko
       WHERE id_penjual = ?
       LIMIT 1`,
      [userId],
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "Kamu belum punya toko" });
    }

    res.status(200).json({ message: "Berhasil", data: rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// Produk dari satu toko (pembeli & penjual)
app.get("/api/toko/:id/produk", authOnly, async (req: Request, res: Response) => {
  try {
    const [tokoRows]: any = await pool.execute(
      `SELECT id, nama_toko, deskripsi_toko, alamat_toko, foto_toko, id_penjual
       FROM tambahtoko
       WHERE id = ?`,
      [req.params.id],
    );

    if (tokoRows.length === 0) {
      return res.status(404).json({ message: "Toko tidak ditemukan" });
    }

    const toko = tokoRows[0];

    const [produkRows]: any = await pool.execute(
      `SELECT id, nama_produk, deskripsi_produk, harga, jenis, stok
       FROM produk
       WHERE id_penjual = ?
       ORDER BY id DESC`,
      [toko.id_penjual],
    );

    res.status(200).json({
      message: "Berhasil mengambil produk toko",
      toko,
      data: produkRows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// ================= PRODUK =================
app.post("/api/produk", penjualOnly, async (req: Request, res: Response) => {
  const result = produkSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      message: "Data tidak valid",
      errors: z.flattenError(result.error).fieldErrors,
    });
  }

  try {
    const userId = (req as any).user.id;
    const { nama_produk, deskripsi_produk, harga, jenis, stok } = result.data;

    await pool.query(
      "INSERT INTO produk(nama_produk, deskripsi_produk, harga, jenis, stok, id_penjual) VALUES (?, ?, ?, ?, ?, ?)",
      [nama_produk, deskripsi_produk, harga, jenis, stok, userId],
    );

    res.status(201).json({
      message: "berhasil menambah produk!",
      data: { nama_produk, deskripsi_produk, harga, jenis, stok },
    });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ message: "Gagal menyimpan data" });
  }
});

// Semua produk (semua penjual)
app.get("/api/produk", authOnly, async (_req: Request, res: Response) => {
  try {
    const [rows]: any = await pool.execute(
      "SELECT id, nama_produk, deskripsi_produk, harga, jenis, stok FROM produk ORDER BY id DESC",
    );

    res.status(200).json({
      message: "Berhasil mengambil produk",
      data: rows,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// Produk milik penjual yang sedang login
app.get("/api/produk/saya", penjualOnly, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;

    const [rows]: any = await pool.execute(
      `SELECT id, nama_produk, deskripsi_produk, harga, jenis, stok
       FROM produk
       WHERE id_penjual = ?
       ORDER BY id DESC`,
      [userId],
    );

    res.status(200).json({ message: "Berhasil mengambil produk", data: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

app.delete("/api/produk/:id", penjualOnly, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;

    const [result] = await pool.execute<ResultSetHeader>(
      "DELETE FROM produk WHERE id = ? AND id_penjual = ?",
      [req.params.id, userId],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "Produk tidak ditemukan" });
    }

    res.status(200).json({ message: "Produk berhasil dihapus" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

app.put("/api/produk/:id", penjualOnly, async (req: Request, res: Response) => {
  const result = produkSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      message: "Data tidak valid",
      errors: z.flattenError(result.error).fieldErrors,
    });
  }

  try {
    const userId = (req as any).user.id;
    const { nama_produk, deskripsi_produk, harga, jenis, stok } = result.data;

    const [update] = await pool.execute<ResultSetHeader>(
      `UPDATE produk
       SET nama_produk = ?, deskripsi_produk = ?, harga = ?, jenis = ?, stok = ?
       WHERE id = ? AND id_penjual = ?`,
      [nama_produk, deskripsi_produk, harga, jenis, stok, req.params.id, userId],
    );

    if (update.affectedRows === 0) {
      return res.status(404).json({ message: "Produk tidak ditemukan" });
    }

    res.status(200).json({
      message: "Produk berhasil diubah",
      data: { nama_produk, deskripsi_produk, harga, jenis, stok },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// ================= PESANAN =================
// Buat pesanan + pembayaran (khusus pembeli)
app.post("/api/pesanan", authOnly, async (req: Request, res: Response) => {
  const user = (req as any).user;

  if (user.role !== "pembeli") {
    return res.status(403).json({ message: "Hanya pembeli yang boleh memesan" });
  }

  const result = pesananSchema.safeParse(req.body);

  if (!result.success) {
    return res.status(400).json({
      message: "Data tidak valid",
      errors: z.flattenError(result.error).fieldErrors,
    });
  }

  const { id_produk, jumlah, metode } = result.data;
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    // Kunci baris produk supaya stok tidak bentrok antar pembeli
    const [produkRows]: any = await conn.execute(
      "SELECT id, id_penjual, harga, stok FROM produk WHERE id = ? FOR UPDATE",
      [id_produk],
    );

    if (produkRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: "Produk tidak ditemukan" });
    }

    const produk = produkRows[0];

    if (produk.stok < jumlah) {
      await conn.rollback();
      return res.status(400).json({ message: "Stok tidak cukup" });
    }

    const [tokoRows]: any = await conn.execute(
      "SELECT id FROM tambahtoko WHERE id_penjual = ? LIMIT 1",
      [produk.id_penjual],
    );

    if (tokoRows.length === 0) {
      await conn.rollback();
      return res
        .status(400)
        .json({ message: "Toko untuk produk ini tidak ditemukan" });
    }

    // Total dihitung di server, bukan dari Flutter
    const total = produk.harga * jumlah;

    const [pesan] = await conn.execute<ResultSetHeader>(
      `INSERT INTO pesanan (id_pembeli, id_toko, id_produk, jumlah, total_harga)
       VALUES (?, ?, ?, ?, ?)`,
      [user.id, tokoRows[0].id, id_produk, jumlah, total],
    );

    await conn.execute(
      "INSERT INTO pembayaran (id_pesanan, metode, jumlah) VALUES (?, ?, ?)",
      [pesan.insertId, metode, total],
    );

    await conn.execute("UPDATE produk SET stok = stok - ? WHERE id = ?", [
      jumlah,
      id_produk,
    ]);

    await conn.commit();

    res.status(201).json({
      message: "Pesanan berhasil dibuat",
      data: { id_pesanan: pesan.insertId, total_harga: total, metode },
    });
  } catch (err) {
    await conn.rollback();
    console.error(err);
    res.status(500).json({ message: "Gagal membuat pesanan" });
  } finally {
    conn.release();
  }
});

// Konfirmasi pembayaran (simulasi) oleh pembeli pemilik pesanan
app.put("/api/pesanan/:id/bayar", authOnly, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user.id;

    const [bayar] = await pool.execute<ResultSetHeader>(
      `UPDATE pembayaran p
       JOIN pesanan o ON o.id = p.id_pesanan
       SET p.status = 'lunas'
       WHERE o.id = ? AND o.id_pembeli = ? AND p.status = 'belum_bayar'`,
      [req.params.id, userId],
    );

    if (bayar.affectedRows === 0) {
      return res
        .status(404)
        .json({ message: "Pesanan tidak ditemukan atau sudah dibayar" });
    }

    await pool.execute("UPDATE pesanan SET status = 'diproses' WHERE id = ?", [
      req.params.id,
    ]);

    res.status(200).json({ message: "Pembayaran berhasil" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Terjadi kesalahan server" });
  }
});

// ================= FALLBACK =================
// Route tidak ditemukan -> JSON, bukan HTML
app.use((_req: Request, res: Response) => {
  res.status(404).json({ message: "Endpoint tidak ditemukan" });
});


// Error handler global -> JSON, bukan HTML
app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ message: err.message || "Terjadi kesalahan server" });
});

// Vercel memakai export ini
export default app;

// Jalankan server hanya di lokal (di Vercel tidak perlu)
if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, () => {
    console.log(`Server berjalan di http://localhost:${PORT}`);
  });
}