import mysql from "mysql2/promise";
import fs from "fs";
import path from "path";
import "dotenv/config";

// Di Vercel: isi dari variabel DB_CA. Di lokal: baca file ca.pem.
const ca = process.env.DB_CA
  ? process.env.DB_CA.replace(/\\n/g, "\n")
  : fs.readFileSync(path.join(process.cwd(), "ca.pem"));

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  ssl: { rejectUnauthorized: false },
  waitForConnections: true,
  connectionLimit: 2,
});

export default pool;