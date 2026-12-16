// Usage:  npm run set-price -- "Tomato" 42 "DA price report"
// Adds today's price for a crop. This runs on YOUR computer or server only. It is not a web page.
import { pool } from "../src/db.js";

const [cropName, priceArg, source = "Manual"] = process.argv.slice(2);
const price = Number(priceArg);
if (!cropName || !(price > 0 && price < 10000) || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6 || source.length > 30) {
  console.error('Usage: npm run set-price -- "Tomato" 42.50 "DA price report"   (price 0.01 to 9999.99, source up to 30 letters)');
  process.exit(1);
}
const [[crop]] = await pool.execute("SELECT CRP_ID FROM CROP WHERE CRP_NAME = ?", [cropName]);
const [[market]] = await pool.execute("SELECT MIN(MKT_ID) AS id FROM MARKET");
if (!crop || !market?.id) { console.error("Crop or market not found."); process.exit(1); }
await pool.execute("INSERT INTO MARKET_PRICE (PRC_PERKILO, PRC_DATE, PRC_SOURCE, CRP_ID, MKT_ID) VALUES (?, CURDATE(), ?, ?, ?)", [price, source, crop.CRP_ID, market.id]);
console.log(`Saved: ${cropName} = ${price} per kilo (${source})`);
await pool.end();
