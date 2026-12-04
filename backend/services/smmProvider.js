const { db } = require("../config/firebase");
let cachedServices = null, cacheTimestamp = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

function detectPlatform(cat = "", name = "") {
  const t = (cat + " " + name).toLowerCase();
  if (t.includes("instagram") || /\big\b/.test(t)) return "Instagram";
  if (t.includes("youtube") || /\byt\b/.test(t)) return "YouTube";
  if (t.includes("telegram") || /\btg\b/.test(t)) return "Telegram";
  if (t.includes("facebook") || /\bfb\b/.test(t)) return "Facebook";
  if (t.includes("twitter") || /\bx\b/.test(t) || t.includes("tweet")) return "X";
  if (t.includes("tiktok")) return "TikTok";
  if (t.includes("spotify")) return "Spotify";
  if (t.includes("linkedin")) return "LinkedIn";
  return "Other";
}

async function getPricingConfig() {
  try {
    const snap = await db.collection("settings").doc("pricing").get();
    if (snap.exists) {
      const d = snap.data();
      return { markupPercent: Number(d.markupPercent ?? 25), minDeposit: Number(d.minDeposit ?? 10), currency: d.currency || "INR" };
    }
  } catch (e) {}
  return { markupPercent: 25, minDeposit: 10, currency: "INR" };
}

async function callProvider(payload) {
  if (!process.env.SMM_API_URL || !process.env.SMM_API_KEY) throw new Error("SMM provider not configured");
  const res = await fetch(process.env.SMM_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: process.env.SMM_API_KEY, ...payload })
  });
  if (!res.ok) throw new Error("Provider HTTP " + res.status);
  const data = await res.json();
  if (data && data.error) throw new Error(String(data.error));
  return data;
}

async function getCatalog({ forceRefresh = false, includeWholesale = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedServices && now - cacheTimestamp < CACHE_TTL_MS) {
    return includeWholesale ? cachedServices : cachedServices.map(({ wholesaleRate, ...p }) => p);
  }
  const [raw, pricing, ovSnap] = await Promise.all([
    callProvider({ action: "services" }),
    getPricingConfig(),
    db.collection("services").get()
  ]);
  if (!Array.isArray(raw)) throw new Error("Invalid catalog from provider");
  const overrides = new Map();
  ovSnap.forEach(doc => overrides.set(String(doc.id), doc.data()));
  const mult = 1 + pricing.markupPercent / 100;
  cachedServices = raw.map(item => {
    const id = String(item.service);
    const ov = overrides.get(id) || {};
    const wholesaleRate = Number(item.rate || 0);
    const rate = ov.customRate != null ? Number(ov.customRate) : Number((wholesaleRate * mult).toFixed(2));
    return {
      serviceId: id,
      name: ov.customName || String(item.name || ""),
      category: ov.customCategory || String(item.category || "General"),
      platform: ov.platform || detectPlatform(item.category, item.name),
      type: String(item.type || "Default"),
      rate,
      wholesaleRate,
      min: Number(item.min || 1),
      max: Number(item.max || 10000),
      refill: Boolean(item.refill),
      cancel: Boolean(item.cancel),
      enabled: ov.enabled !== undefined ? Boolean(ov.enabled) : true
    };
  }).filter(s => includeWholesale || s.enabled);
  cacheTimestamp = now;
  return includeWholesale ? cachedServices : cachedServices.map(({ wholesaleRate, ...p }) => p);
}

async function placeProviderOrder({ serviceId, link, quantity }) {
  if (process.env.SMM_SANDBOX_MODE === "true") return { order: "SANDBOX-" + Date.now(), sandbox: true };
  return callProvider({ action: "add", service: serviceId, link, quantity });
}

async function checkProviderOrderStatus(extId) {
  if (String(extId).startsWith("SANDBOX-")) return { status: "Completed", remains: "0", start_count: "100", sandbox: true };
  return callProvider({ action: "status", order: extId });
}

async function getProviderBalance() {
  return callProvider({ action: "balance" });
}

module.exports = { getCatalog, getPricingConfig, placeProviderOrder, checkProviderOrderStatus, getProviderBalance };
