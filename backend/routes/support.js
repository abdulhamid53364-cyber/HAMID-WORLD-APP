const express = require("express");
const crypto = require("crypto");
const { db, FieldValue } = require("../config/firebase");
const { verifyFirebaseToken, writeAuditLog } = require("../middleware/auth");

const router = express.Router();

// GET /api/support/tickets - List current user's tickets
router.get("/tickets", verifyFirebaseToken, async (req, res) => {
  try {
    const snap = await db.collection("support_tickets").where("uid", "==", req.user.uid).get();
    const tickets = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
    res.json({ tickets });
  } catch (err) {
    res.status(500).json({ error: "Failed to load support tickets" });
  }
});

// POST /api/support/tickets - Create a new ticket
router.post("/tickets", verifyFirebaseToken, async (req, res) => {
  try {
    const subject = String(req.body?.subject || "").trim().slice(0, 140);
    const category = String(req.body?.category || "Order").trim().slice(0, 40);
    const orderId = String(req.body?.orderId || "").trim().slice(0, 60);
    const message = String(req.body?.message || "").trim().slice(0, 2000);

    if (!subject || !message) {
      return res.status(400).json({ error: "Subject and message are required" });
    }

    const ticketId = "TKT-" + Date.now() + "-" + crypto.randomBytes(2).toString("hex").toUpperCase();
    const nowMs = Date.now();
    const ticket = {
      ticketId,
      uid: req.user.uid,
      userEmail: req.user.email || "",
      subject,
      category,
      orderId,
      status: "open",
      messages: [
        {
          sender: "user",
          senderEmail: req.user.email || "",
          text: message,
          createdAtMs: nowMs
        }
      ],
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    await db.collection("support_tickets").doc(ticketId).set(ticket);
    await writeAuditLog({
      actorUid: req.user.uid,
      actorEmail: req.user.email,
      action: "ticket.created",
      targetType: "ticket",
      targetId: ticketId,
      details: { subject, category, orderId },
      ip: req.ip
    });

    res.status(201).json({ ticket });
  } catch (err) {
    res.status(500).json({ error: "Failed to create support ticket" });
  }
});

// POST /api/support/tickets/:id/reply - User reply to own ticket
router.post("/tickets/:id/reply", verifyFirebaseToken, async (req, res) => {
  try {
    const text = String(req.body?.message || "").trim().slice(0, 2000);
    if (!text) return res.status(400).json({ error: "Reply message is required" });

    const ref = db.collection("support_tickets").doc(req.params.id);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: "Ticket not found" });

    const data = snap.data();
    if (data.uid !== req.user.uid && req.userRole !== "admin") {
      return res.status(403).json({ error: "Access denied" });
    }

    const msg = {
      sender: req.userRole === "admin" ? "admin" : "user",
      senderEmail: req.user.email || "",
      text,
      createdAtMs: Date.now()
    };

    await ref.update({
      status: req.userRole === "admin" ? "answered" : "open",
      messages: FieldValue.arrayUnion(msg),
      updatedAtMs: Date.now(),
      updatedAt: FieldValue.serverTimestamp()
    });

    res.json({ ok: true, message: msg });
  } catch (err) {
    res.status(500).json({ error: "Failed to post reply" });
  }
});

// GET /api/support/notifications - Fetch user + global notifications
router.get("/notifications", verifyFirebaseToken, async (req, res) => {
  try {
    const [userSnap, globalSnap] = await Promise.all([
      db.collection("notifications").where("uid", "==", req.user.uid).get(),
      db.collection("notifications").where("uid", "==", "all").get()
    ]);

    const notifications = [...userSnap.docs, ...globalSnap.docs]
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0))
      .slice(0, 40);

    res.json({ notifications });
  } catch (err) {
    res.status(500).json({ error: "Failed to load notifications" });
  }
});

module.exports = router;
