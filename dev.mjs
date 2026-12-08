// Serveur de dev local, sans dépendance : sert public/ et /api/departures.
// Lancement : npm run dev  (lit .env.local via --env-file)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import handler from "./api/departures.js";

const PORT = 3000;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "public");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");

  // API : petit adaptateur vers res.status().json() fourni par Vercel en prod
  if (url.pathname === "/api/departures") {
    res.status = (code) => ((res.statusCode = code), res);
    res.json = (body) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(body));
    };
    return handler(req, res);
  }

  // Fichiers statiques, avec garde anti path traversal (../)
  const file = normalize(join(ROOT, url.pathname === "/" ? "index.html" : url.pathname));
  if (!file.startsWith(ROOT + sep)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end("404");
  }
}).listen(PORT, "127.0.0.1", () => console.log(`→ http://localhost:${PORT}`));
