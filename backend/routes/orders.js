const express = require("express");
const crypto = require("crypto");
const { db, FieldValue } = require("../config/firebase");
const { verifyFirebaseToken, writeAuditLog } = require("../middleware/auth");
const { getCatalog, placeProviderOrder, checkProviderOrderStatus } = require("../services/smmProvider");

const router = express.Router();

function isValidHttpUrl(str) {
  try {
    const u = new URL(String(str));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeStatus(raw = "") {
  const s = String(raw).toLowerCase();
  if (s.includes("complet")) return "completed";
  if (s.includes("partial")) return "partial";
  if (s.includes("cancel") || s.includes("refund")) return "cancelled";
  if (s.includes("progress") || s.includes("process")) return "processing";
  return "pending";
}

// GET /api/orders - List authenticated user's orders
router.get("/", verifyFirebaseToken, async (req, res) => {
  try {
    const snap = await db.collection("orders")
      .where("uid", "==", req.user.uid)
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();

    const orders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    res.json({ orders });
  } catch (err) {
    // Fallback if composite index is still building
    try {
      const snap = await db.collection("orders").where("uid", "==", req.user.uid).get();
      const orders = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
      res.json({ orders });
    } catch (e) {
      res.status(500).json({ error: "Failed to load orders" });
    }
  }
});

// POST /api/orders - Validate, deduct wallet atomically, and submit to provider
router.post("/", verifyFirebaseToken, async (req, res) => {
  try {
    const { serviceId, link, quantity, idempotencyKey } = req.body || {};
    const qty = Number(quantity);

    if (!serviceId || !link || !Number.isInteger(qty) || qty <= 0) {
      return res.status(400).json({ error: "Valid serviceId, link, and integer quantity are required" });
    }
    if (!isValidHttpUrl(link)) {
      return res.status(400).json({ error: "Link must be a valid http:// or https:// URL" });
    }

    // Duplicate request protection
    const idemKey = idempotencyKey
      ? crypto.createHash("sha256").update(`${req.user.uid}:${idempotencyKey}`).digest("hex")
      : null;

    if (idemKey) {
      const existing = await db.collection("orders").where("idempotencyHash", "==", idemKey).limit(1).get();
      if (!existing.empty) {
        return res.status(200).json({ order: { id: existing.docs[0].id, ...existing.docs[0].data() }, duplicate: true });
      }
    }

    const catalog = await getCatalog();
    const service = catalog.find(s => String(s.serviceId) === String(serviceId));
    if (!service || !service.enabled) {
      return res.status(404).json({ error: "Selected service is unavailable" });
    }
    if (qty < service.min || qty > service.max) {
      return res.status(400).json({ error: `Quantity must be between ${service.min} and ${service.max}` });
    }

    const charge = Number(((service.rate / 1000) * qty).toFixed(2));
    if (charge <= 0) {
      return res.status(400).json({ error: "Invalid calculated order amount" });
    }

    const orderId = "HW-" + Date.now() + "-" + crypto.randomBytes(2).toString("hex").toUpperCase();
    const uid = req.user.uid;
    const walletRef = db.collection("wallets").doc(uid);
    const orderRef = db.collection("orders").doc(orderId);
    const txRef = db.collection("transactions").doc();

    // Atomic wallet deduction + order creation
    await db.runTransaction(async (t) => {
      const wSnap = await t.get(walletRef);
      const balance = wSnap.exists ? Number(wSnap.data().balance || 0) : 0;
      if (balance < charge) {
        throw new Error("INSUFFICIENT_BALANCE");
      }
      const newBalance = Number((balance - charge).toFixed(2));

      t.set(walletRef, {
        uid,
        balance: newBalance,
        currency: "INR",
        totalSpent: FieldValue.increment(charge),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      t.set(orderRef, {
        orderId,
        uid,
        userEmail: req.user.email || "",
        serviceId: service.serviceId,
        serviceName: service.name,
        platform: service.platform,
        category: service.category,
        link: String(link).trim(),
        quantity: qty,
        ratePer1000: service.rate,
        charge,
        status: "pending",
        providerOrderId: null,
        remains: qty,
        startCount: 0,
        idempotencyHash: idemKey,
        createdAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      t.set(txRef, {
        txId: txRef.id,
        uid,
        type: "order_debit",
        amount: -charge,
        balanceAfter: newBalance,
        referenceId: orderId,
        description: `Order ${orderId}: ${service.name} (${qty})`,
        createdAt: FieldValue.serverTimestamp()
      });
    });

    // Dispatch to SMM Provider
    try {
      const providerRes = await placeProviderOrder({
        serviceId: service.serviceId,
        link: String(link).trim(),
        quantity: qty
      });

      const providerOrderId = String(providerRes.order || "");
      await orderRef.update({
        providerOrderId,
        status: "processing",
        sandbox: Boolean(providerRes.sandbox),
        updatedAt: FieldValue.serverTimestamp()
      });

      await db.collection("users").doc(uid).set({
        totalOrders: FieldValue.increment(1),
        totalSpent: FieldValue.increment(charge),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      await writeAuditLog({
        actorUid: uid,
        actorEmail: req.user.email,
        action: "order.created",
        targetType: "order",
        targetId: orderId,
        details: { serviceId: service.serviceId, quantity: qty, charge, providerOrderId },
        ip: req.ip
      });

      return res.status(201).json({
        order: { id: orderId, orderId, status: "processing", providerOrderId, charge, quantity: qty, serviceName: service.name }
      });
    } catch (providerErr) {
      // Automatic full refund if provider rejects the order
      await db.runTransaction(async (t) => {
        const wSnap = await t.get(walletRef);
        const bal = wSnap.exists ? Number(wSnap.data().balance || 0) : 0;
        const refundedBal = Number((bal + charge).toFixed(2));
        t.update(walletRef, { balance: refundedBal, totalSpent: FieldValue.increment(-charge), updatedAt: FieldValue.serverTimestamp() });
        t.update(orderRef, { status: "cancelled", errorMessage: providerErr.message, updatedAt: FieldValue.serverTimestamp() });
        const refTx = db.collection("transactions").doc();
        t.set(refTx, {
          txId: refTx.id,
          uid,
          type: "order_refund",
          amount: charge,
          balanceAfter: refundedBal,
          referenceId: orderId,
          description: `Auto-refund for failed order ${orderId}`,
          createdAt: FieldValue.serverTimestamp()
        });
      });

      return res.status(502).json({ error: `Provider error (wallet refunded): ${providerErr.message}` });
    }
  } catch (err) {
    if (err.message === "INSUFFICIENT_BALANCE") {
      return res.status(400).json({ error: "Insufficient wallet balance. Please add funds first." });
    }
    res.status(500).json({ error: err.message || "Failed to place order" });
  }
});

// POST /api/orders/:id/sync - Sync live status from SMM provider
router.post("/:id/sync", verifyFirebaseToken, async (req, res) => {
  try {
    const orderRef = db.collection("orders").doc(req.params.id);
    const snap = await orderRef.get();
    if (!snap.exists) return res.status(404).json({ error: "Order not found" });

    const order = snap.data();
    if (order.uid !== req.user.uid && req.userRole !== "admin") {
      return res.status(403).json({ error: "Access denied" });
    }
    if (!order.providerOrderId) {
      return res.json({ order: { id: snap.id, ...order } });
    }

    const statusData = await checkProviderOrderStatus(order.providerOrderId);
    const newStatus = normalizeStatus(statusData.status);
    const remains = Number(statusData.remains ?? order.remains ?? 0);
    const startCount = Number(statusData.start_count ?? order.startCount ?? 0);

    await orderRef.update({
      status: newStatus,
      remains,
      startCount,
      updatedAt: FieldValue.serverTimestamp()
    });

    res.json({ order: { id: snap.id, ...order, status: newStatus, remains, startCount } });
  } catch (err) {
    res.status(502).json({ error: `Status sync failed: ${err.message}` });
  }
});

module.exports = router;
