import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const endpoint = process.env.ACTIVEPIECES_CATALOG_URL?.trim()
  || "http://127.0.0.1:8080/api/v1/pieces";
const response = await fetch(endpoint, { headers: { Accept: "application/json" } });
if (!response.ok) throw new Error(`Activepieces catalog request failed (${response.status})`);
const pieces = await response.json();
if (!Array.isArray(pieces) || pieces.length === 0) throw new Error("Activepieces returned an empty catalog");

const catalog = pieces
  .filter((piece) => typeof piece.displayName === "string" && typeof piece.name === "string" && typeof piece.logoUrl === "string")
  .map((piece) => ({
    name: piece.displayName,
    pieceName: piece.name,
    logoUrl: piece.logoUrl,
    pieceId: piece.id,
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

if (catalog.length < 400) throw new Error(`Refusing to write an incomplete catalog (${catalog.length} entries)`);
const destination = resolve("src/data/activepieces-apps.json");
await writeFile(destination, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
console.log(`Updated ${catalog.length} Activepieces app records with provider logo URLs.`);
