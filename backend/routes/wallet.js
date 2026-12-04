const express = require("express");
const crypto = require("crypto");
const { db, FieldValue } = require("../config/firebase");
const { verifyFirebaseToken, writeAuditLog } = require("../middleware/auth");
const { getPricingConfig } = require("../services/smmProvider");

const router = express.Router();

// GET /api/wallet - Get authenticated user's wallet balance and ledger transactions
router.get("/", verifyFirebaseToken, async (req, res) => {
  try {
    const uid = req.user.uid;
    const [walletSnap, txSnap, paySnap] = await Promise.all([
      db.collection("wallets").doc(uid).get(),
      db.collection("transactions").where("uid", "==", uid).get(),
      db.collection("payments").where("uid", "==", uid).get()
    ]);

    const wallet = walletSnap.exists
      ? walletSnap.data()
      : { uid, balance: 0, currency: "INR", totalDeposited: 0, totalSpent: 0 };

    const transactions = txSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 100);

    const payments = paySnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 50);

    res.json({ wallet, transactions, payments });
  } catch (err) {
    res.status(500).json({ error: "Failed to load wallet data" });
  }
});

// POST /api/wallet/create-payment - Create a server-tracked deposit request
router.post("/create-payment", verifyFirebaseToken, async (req, res) => {
  try {
    const amount = Number(req.body?.amount);
    const gateway = String(req.body?.gateway || "razorpay").toLowerCase();
    const pricing = await getPricingConfig();

    if (!Number.isFinite(amount) || amount < pricing.minDeposit || amount > 100000) {
      return res.status(400).json({ error: `Deposit amount must be between ₹${pricing.minDeposit} and ₹100,000` });
    }

    const paymentId = "PAY-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
    const uid = req.user.uid;
    let gatewayOrderId = null;

    // Optional live Razorpay order creation if credentials are set
    if (gateway === "razorpay" && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
      const authHeader = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64");
      const rpRes = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Basic ${authHeader}`
        },
        body: JSON.stringify({
          amount: Math.round(amount * 100),
          currency: pricing.currency || "INR",
          receipt: paymentId,
          notes: { uid, paymentId }
        })
      });
      const rpData = await rpRes.json();
      if (!rpRes.ok) {
        return res.status(502).json({ error: rpData?.error?.description || "Payment gateway order creation failed" });
      }
      gatewayOrderId = rpData.id;
    }

    const paymentDoc = {
      paymentId,
      uid,
      userEmail: req.user.email || "",
      amount: Number(amount.toFixed(2)),
      currency: pricing.currency || "INR",
      gateway,
      gatewayOrderId,
      gatewayPaymentId: null,
      status: "pending",
      createdAtMs: Date.now(),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    await db.collection("payments").doc(paymentId).set(paymentDoc);

    await writeAuditLog({
      actorUid: uid,
      actorEmail: req.user.email,
      action: "payment.initiated",
      targetType: "payment",
      targetId: paymentId,
      details: { amount, gateway, gatewayOrderId },
      ip: req.ip
    });

    res.status(201).json({
      payment: paymentDoc,
      razorpayKeyId: process.env.RAZORPAY_KEY_ID || null
    });
  } catch (err) {
    res.status(500).json({ error: err.message || "Unable to initiate payment" });
  }
});

// POST /api/wallet/webhook - Cryptographically verified payment gateway webhook
router.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) {
      return res.status(503).json({ error: "Payment webhook secret not configured" });
    }

    const signature = req.headers["x-razorpay-signature"] || req.headers["x-webhook-signature"] || "";
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
    const expectedSig = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

    if (!signature || signature.length !== expectedSig.length ||
        !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig))) {
      return res.status(401).json({ error: "Invalid webhook signature" });
    }

    const payload = Buffer.isBuffer(req.body) ? JSON.parse(rawBody.toString("utf8")) : req.body;
    const entity = payload?.payload?.payment?.entity || payload;
    const paymentId = entity?.notes?.paymentId || payload?.paymentId;
    const gatewayPaymentId = String(entity?.id || payload?.gatewayPaymentId || "");
    const status = String(entity?.status || payload?.status || "").toLowerCase();

    if (!paymentId || !gatewayPaymentId) {
      return res.status(400).json({ error: "Missing paymentId or gatewayPaymentId" });
    }

    if (status !== "captured" && status !== "paid" && status !== "succeeded") {
      return res.status(200).json({ ignored: true, status });
    }

    // Duplicate gateway payment ID protection
    const dupSnap = await db.collection("payments").where("gatewayPaymentId", "==", gatewayPaymentId).limit(1).get();
    if (!dupSnap.empty) {
      return res.status(200).json({ ok: true, duplicate: true });
    }

    const payRef = db.collection("payments").doc(String(paymentId));

    await db.runTransaction(async (t) => {
      const pSnap = await t.get(payRef);
      if (!pSnap.exists) throw new Error("PAYMENT_NOT_FOUND");
      const pData = pSnap.data();
      if (pData.status === "paid") return; // Already credited

      const creditAmount = Number(pData.amount);
      const walletRef = db.collection("wallets").doc(pData.uid);
      const wSnap = await t.get(walletRef);
      const currentBal = wSnap.exists ? Number(wSnap.data().balance || 0) : 0;
      const newBal = Number((currentBal + creditAmount).toFixed(2));

      t.update(payRef, {
        status: "paid",
        gatewayPaymentId,
        verifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });

      t.set(walletRef, {
        uid: pData.uid,
        balance: newBal,
        currency: pData.currency || "INR",
        totalDeposited: FieldValue.increment(creditAmount),
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });

      const txRef = db.collection("transactions").doc();
      t.set(txRef, {
        txId: txRef.id,
        uid: pData.uid,
        type: "deposit",
        amount: creditAmount,
        balanceAfter: newBal,
        referenceId: paymentId,
        description: `Verified deposit via ${pData.gateway} (${gatewayPaymentId})`,
        createdAtMs: Date.now(),
        createdAt: FieldValue.serverTimestamp()
      });
    });

    await writeAuditLog({
      actorUid: "webhook",
      action: "payment.verified",
      targetType: "payment",
      targetId: paymentId,
      details: { gatewayPaymentId }
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message || "Webhook processing failed" });
  }
});

module.exports = router;
