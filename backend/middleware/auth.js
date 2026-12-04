const { auth, db, FieldValue } = require("../config/firebase");

async function writeAuditLog({ actorUid, actorEmail, action, targetType, targetId, details = {}, ip = "" }) {
  try {
    await db.collection("audit_logs").add({
      actorUid: actorUid || "system",
      actorEmail: actorEmail || null,
      action,
      targetType,
      targetId: String(targetId || ""),
      details,
      ip,
      createdAt: FieldValue.serverTimestamp()
    });
  } catch (err) {
    console.error("Audit log error:", err.message);
  }
}

async function verifyFirebaseToken(req, res, next) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Authentication required" });
  }
  try {
    const token = header.slice(7);
    const decoded = await auth.verifyIdToken(token);
    req.user = decoded;

    // Auto-provision user profile & zero-balance wallet on first authenticated API call
    const userRef = db.collection("users").doc(decoded.uid);
    const walletRef = db.collection("wallets").doc(decoded.uid);
    const userSnap = await userRef.get();

    if (!userSnap.exists) {
      const isInitialAdmin =
        process.env.ADMIN_EMAIL &&
        decoded.email &&
        decoded.email.toLowerCase() === process.env.ADMIN_EMAIL.toLowerCase();

      const role = isInitialAdmin ? "admin" : "user";
      const batch = db.batch();
      batch.set(userRef, {
        uid: decoded.uid,
        email: decoded.email || "",
        displayName: decoded.name || (decoded.email ? decoded.email.split("@")[0] : "Member"),
        role,
        status: "active",
        totalOrders: 0,
        totalSpent: 0,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
      batch.set(walletRef, {
        uid: decoded.uid,
        balance: 0,
        currency: "INR",
        totalDeposited: 0,
        totalSpent: 0,
        updatedAt: FieldValue.serverTimestamp()
      });
      await batch.commit();
      req.userRole = role;
    } else {
      const userData = userSnap.data();
      if (userData.status === "suspended") {
        return res.status(403).json({ error: "Account is suspended. Contact support." });
      }
      req.userRole = decoded.admin === true || userData.role === "admin" ? "admin" : "user";
    }

    next();
  } catch (error) {
    return res.status(401).json({ error: "Invalid or expired login token" });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.userRole !== "admin") {
    return res.status(403).json({ error: "Administrator privileges required" });
  }
  next();
}

module.exports = { verifyFirebaseToken, requireAdmin, writeAuditLog };
