const express = require("express");
const { auth, db, FieldValue } = require("../config/firebase");
const { verifyFirebaseToken, requireAdmin, writeAuditLog } = require("../middleware/auth");
const { getCatalog, getPricingConfig, getProviderBalance, checkProviderOrderStatus } = require("../services/smmProvider");

const router = express.Router();
router.use(verifyFirebaseToken, requireAdmin);

// GET /api/admin/overview - Platform KPIs & Provider Balance
router.get("/overview", async (req, res) => {
  try {
    const [usersSnap, ordersSnap, paymentsSnap, ticketsSnap, pricing] = await Promise.all([
      db.collection("users").get(),
      db.collection("orders").get(),
      db.collection("payments").get(),
      db.collection("support_tickets").where("status", "==", "open").get(),
      getPricingConfig()
    ]);

    let totalRevenue = 0;
    let activeOrders = 0;
    ordersSnap.forEach(d => {
      const o = d.data();
      if (o.status !== "cancelled") totalRevenue += Number(o.charge || 0);
      if (o.status === "pending" || o.status === "processing") activeOrders++;
    });

    let totalDeposits = 0;
    let pendingPayments = 0;
    paymentsSnap.forEach(d => {
      const p = d.data();
      if (p.status === "paid") totalDeposits += Number(p.amount || 0);
      if (p.status === "pending") pendingPayments++;
    });

    let providerBalance = null;
    try {
      providerBalance = await getProviderBalance();
    } catch (e) {
      providerBalance = { error: e.message };
    }

    res.json({
      stats: {
        totalUsers: usersSnap.size,
        totalOrders: ordersSnap.size,
        activeOrders,
        totalRevenue: Number(totalRevenue.toFixed(2)),
        totalDeposits: Number(totalDeposits.toFixed(2)),
        pendingPayments,
        openTickets: ticketsSnap.size
      },
      providerBalance,
      pricing,
      sandboxMode: process.env.SMM_SANDBOX_MODE === "true"
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load admin overview" });
  }
});

// GET /api/admin/users - List all users with wallet balances
router.get("/users", async (req, res) => {
  try {
    const [uSnap, wSnap] = await Promise.all([
      db.collection("users").get(),
      db.collection("wallets").get()
    ]);
    const wallets = new Map();
    wSnap.forEach(d => wallets.set(d.id, d.data()));

    const users = uSnap.docs.map(d => {
      const u = d.data();
      const w = wallets.get(d.id) || { balance: 0, totalDeposited: 0, totalSpent: 0 };
      return { id: d.id, ...u, wallet: w };
    });
    res.json({ users });
  } catch (err) {
    res.status(500).json({ error: "Failed to load users" });
  }
});

// PATCH /api/admin/users/:uid - Update user role or status
router.patch("/users/:uid", async (req, res) => {
  try {
    const targetUid = req.params.uid;
    const { role, status } = req.body || {};
    const updates = { updatedAt: FieldValue.serverTimestamp() };

    if (role && ["user", "admin"].includes(role)) {
      updates.role = role;
      await auth.setCustomUserClaims(targetUid, { admin: role === "admin" });
    }
    if (status && ["active", "suspended"].includes(status)) {
      updates.status = status;
    }

    await db.collection("users").doc(targetUid).update(updates);
    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "admin.user.updated",
      targetType: "user",
      targetId: targetUid,
      details: { role, status },
      ip: req.ip
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to update user" });
  }
});

// GET /api/admin/services - Full catalog including wholesale rates & disabled items
router.get("/services", async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === "1";
    const services = await getCatalog({ forceRefresh, includeWholesale: true });
    res.json({ services });
  } catch (err) {
    res.status(502).json({ error: err.message || "Failed to load provider catalog" });
  }
});

// PATCH /api/admin/services/:serviceId - Override rate, name, category, or enabled status
router.patch("/services/:serviceId", async (req, res) => {
  try {
    const serviceId = String(req.params.serviceId);
    const { enabled, customRate, customName, customCategory } = req.body || {};
    const patch = { updatedAt: FieldValue.serverTimestamp() };

    if (enabled !== undefined) patch.enabled = Boolean(enabled);
    if (customRate !== undefined) patch.customRate = customRate === null || customRate === "" ? null : Number(customRate);
    if (customName !== undefined) patch.customName = String(customName).trim();
    if (customCategory !== undefined) patch.customCategory = String(customCategory).trim();

    await db.collection("services").doc(serviceId).set(patch, { merge: true });
    await getCatalog({ forceRefresh: true, includeWholesale: true });

    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "admin.service.updated",
      targetType: "service",
      targetId: serviceId,
      details: patch,
      ip: req.ip
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to update service override" });
  }
});

// POST /api/admin/settings - Update pricing markup, min deposit, and site settings
router.post("/settings", async (req, res) => {
  try {
    const { markupPercent, minDeposit, siteTitle, supportEmail, announcement } = req.body || {};
    if (markupPercent !== undefined || minDeposit !== undefined) {
      const pricingPatch = { updatedAt: FieldValue.serverTimestamp() };
      if (markupPercent !== undefined) pricingPatch.markupPercent = Math.max(0, Number(markupPercent));
      if (minDeposit !== undefined) pricingPatch.minDeposit = Math.max(1, Number(minDeposit));
      await db.collection("settings").doc("pricing").set(pricingPatch, { merge: true });
      await getCatalog({ forceRefresh: true, includeWholesale: true });
    }

    if (siteTitle !== undefined || supportEmail !== undefined || announcement !== undefined) {
      const pubPatch = { updatedAt: FieldValue.serverTimestamp() };
      if (siteTitle !== undefined) pubPatch.siteTitle = String(siteTitle).trim();
      if (supportEmail !== undefined) pubPatch.supportEmail = String(supportEmail).trim();
      if (announcement !== undefined) pubPatch.announcement = String(announcement).trim();
      await db.collection("settings").doc("public").set(pubPatch, { merge: true });
    }

    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "admin.settings.updated",
      targetType: "settings",
      targetId: "global",
      details: req.body || {},
      ip: req.ip
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: "Failed to update settings" });
  }
});

// GET /api/admin/orders - List all platform orders
router.get("/orders", async (req, res) => {
  try {
    const snap = await db.collection("orders").get();
    const orders = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 200);
    res.json({ orders });
  } catch (err) {
    res.status(500).json({ error: "Failed to load orders" });
  }
});

// POST /api/admin/orders/:orderId/refund - Atomic refund for cancelled/partial order
router.post("/orders/:orderId/refund", async (req, res) => {
  try {
    const orderId = req.params.orderId;
    const reason = String(req.body?.reason || "Admin order refund").trim();
    const customAmount = req.body?.amount !== undefined ? Number(req.body.amount) : null;

    const orderRef = db.collection("orders").doc(orderId);
    let refundedAmount = 0;
    let targetUid = "";

    await db.runTransaction(async (t) => {
      const oSnap = await t.get(orderRef);
      if (!oSnap.exists) throw new Error("ORDER_NOT_FOUND");
      const order = oSnap.data();
      if (order.refunded) throw new Error("ALREADY_REFUNDED");

      targetUid = order.uid;
      refundedAmount = customAmount !== null && customAmount > 0
        ? Math.min(Number(order.charge), Number(customAmount.toFixed(2)))
        : Number(order.charge);

      const walletRef = db.collection("wallets").doc(targetUid);
      const wSnap = await t.get(walletRef);
      const curBal = wSnap.exists ? Number(wSnap.data().balance || 0) : 0;
      const newBal = Number((curBal + refundedAmount).toFixed(2));

      t.update(walletRef, {
        balance: newBal,
        totalSpent: FieldValue.increment(-refundedAmount),
        updatedAt: FieldValue.serverTimestamp()
      });

      t.update(orderRef, {
        status: refundedAmount < Number(order.charge) ? "partial" : "cancelled",
        refunded: true,
        refundedAmount,
        refundReason: reason,
        updatedAt: FieldValue.serverTimestamp()
      });

      const refundRef = db.collection("refunds").doc();
      t.set(refundRef, {
        refundId: refundRef.id,
        orderId,
        uid: targetUid,
        amount: refundedAmount,
        reason,
        processedBy: req.user.uid,
        createdAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp()
      });

      const txRef = db.collection("transactions").doc();
      t.set(txRef, {
        txId: txRef.id,
        uid: targetUid,
        type: "refund",
        amount: refundedAmount,
        balanceAfter: newBal,
        referenceId: orderId,
        description: `Refund for ${orderId}: ${reason}`,
        createdAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "admin.order.refunded",
      targetType: "order",
      targetId: orderId,
      details: { targetUid, refundedAmount, reason },
      ip: req.ip
    });

    res.json({ ok: true, refundedAmount });
  } catch (err) {
    res.status(400).json({ error: err.message || "Refund failed" });
  }
});

// GET /api/admin/payments - List all payment requests
router.get("/payments", async (req, res) => {
  try {
    const snap = await db.collection("payments").get();
    const payments = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 200);
    res.json({ payments });
  } catch (err) {
    res.status(500).json({ error: "Failed to load payments" });
  }
});

// POST /api/admin/payments/:paymentId/verify - Admin verified gateway settlement
router.post("/payments/:paymentId/verify", async (req, res) => {
  try {
    const paymentId = req.params.paymentId;
    const gatewayRef = String(req.body?.gatewayPaymentId || "").trim();
    if (!gatewayRef) {
      return res.status(400).json({ error: "Gateway transaction ID is required for verification" });
    }

    const dupSnap = await db.collection("payments").where("gatewayPaymentId", "==", gatewayRef).limit(1).get();
    if (!dupSnap.empty) {
      return res.status(400).json({ error: "Duplicate gateway transaction ID" });
    }

    const payRef = db.collection("payments").doc(paymentId);
    await db.runTransaction(async (t) => {
      const pSnap = await t.get(payRef);
      if (!pSnap.exists) throw new Error("Payment record not found");
      const p = pSnap.data();
      if (p.status === "paid") throw new Error("Payment already verified");

      const credit = Number(p.amount);
      const walletRef = db.collection("wallets").doc(p.uid);
      const wSnap = await t.get(walletRef);
      const curBal = wSnap.exists ? Number(wSnap.data().balance || 0) : 0;
      const newBal = Number((curBal + credit).toFixed(2));

      t.update(payRef, {
        status: "paid",
        gatewayPaymentId: gatewayRef,
        verifiedBy: req.user.uid,
        verifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      t.set(walletRef, {
        uid: p.uid,
        balance: newBal,
        currency: p.currency || "INR",
        totalDeposited: FieldValue.increment(credit),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      const txRef = db.collection("transactions").doc();
      t.set(txRef, {
        txId: txRef.id,
        uid: p.uid,
        type: "deposit",
        amount: credit,
        balanceAfter: newBal,
        referenceId: paymentId,
        description: `Verified payment ${paymentId} (Ref: ${gatewayRef})`,
        createdAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "admin.payment.verified",
      targetType: "payment",
      targetId: paymentId,
      details: { gatewayRef },
      ip: req.ip
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message || "Verification failed" });
  }
});

// GET /api/admin/tickets - All support tickets
router.get("/tickets", async (req, res) => {
  try {
    const snap = await db.collection("support_tickets").get();
    const tickets = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
    res.json({ tickets });
  } catch (err) {
    res.status(500).json({ error: "Failed to load tickets" });
  }
});

// POST /api/admin/notifications - Broadcast or send user notification
router.post("/notifications", async (req, res) => {
  try {
    const uid = String(req.body?.uid || "all").trim();
    const title = String(req.body?.title || "").trim().slice(0, 120);
    const body = String(req.body?.body || "").trim().slice(0, 600);
    if (!title || !body) return res.status(400).json({ error: "Title and message body required" });

    const docRef = await db.collection("notifications").add({
      uid,
      title,
      body,
      read: false,
      createdAtMs: Date.now(),
      createdAt: FieldValue.serverTimestamp()
    });

    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "admin.notification.sent",
      targetType: "notification",
      targetId: docRef.id,
      details: { uid, title },
      ip: req.ip
    });

    res.status(201).json({ ok: true, id: docRef.id });
  } catch (err) {
    res.status(500).json({ error: "Failed to send notification" });
  }
});

// GET /api/admin/audit-logs - Recent audit trail
router.get("/audit-logs", async (req, res) => {
  try {
    const snap = await db.collection("audit_logs").orderBy("createdAt", "desc").limit(100).get();
    const logs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    res.json({ logs });
  } catch (err) {
    res.status(500).json({ error: "Failed to load audit logs" });
  }
});

module.exports = router;
