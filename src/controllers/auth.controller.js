import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { getDb } from "../config/firebase.js";
import { FieldValue } from "firebase-admin/firestore";

export async function bootstrapAdmin(req, res) {
  const { username, password } = req.body || {};

  if (!username || !password || password.length < 12) {
    return res.status(400).json({
      message: "Username and password (at least 12 characters) are required",
    });
  }
  const db = getDb();
  const existing = await db.collection("admins").limit(1).get();
  if (!existing.empty)
    return res.status(403).json({ message: "Bootstrap is already completed" });
  const passwordHash = await bcrypt.hash(password, 12);
  await db.collection("admins").add({
    username,
    passwordHash,
    createdAt: FieldValue.serverTimestamp(),
  });
  res.status(201).json({ message: "Admin created. You can now log in." });
}

export async function login(req, res) {
  const { username, password } = req.body || {};
  if (!username || !password)
    return res
      .status(400)
      .json({ message: "Username and password are required" });
  const db = getDb();
  const snapshot = await db
    .collection("admins")
    .where("username", "==", username)
    .limit(1)
    .get();
  if (snapshot.empty)
    return res.status(401).json({ message: "Invalid username or password" });
  const adminDoc = snapshot.docs[0];
  const valid = await bcrypt.compare(password, adminDoc.data().passwordHash);
  if (!valid)
    return res.status(401).json({ message: "Invalid username or password" });
  const token = jwt.sign(
    { adminId: adminDoc.id, username },
    process.env.JWT_SECRET,
    { expiresIn: "12h" },
  );
  res.json({ token, username });
}
