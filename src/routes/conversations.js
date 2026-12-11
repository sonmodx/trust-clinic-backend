import express from "express";
import { getDb } from "../config/firebase.js";

import {
  updateConversationStatus,
  assignConversation,
  markConversationAsRead,
} from "../services/conversation.js";

const router = express.Router();
// const db = getDb();

/**
 * GET /api/conversations
 * ดึงรายการ Conversation ล่าสุด
 *
 * Query:
 * ?status=open&limit=20
 */
router.get("/", async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const db = getDb();

    let query = db
      .collection("conversations")
      .orderBy("latestMessageAt", "desc")
      .limit(limit);

    if (req.query.status) {
      query = db
        .collection("conversations")
        .where("status", "==", req.query.status)
        .orderBy("latestMessageAt", "desc")
        .limit(limit);
    }

    const snapshot = await query.get();

    const conversations = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    res.json({ success: true, conversations });
  } catch (error) {
    console.error("Get conversations error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

/**
 * GET /api/conversations/:id
 * ดูรายละเอียด Conversation
 */
router.get("/:id", async (req, res) => {
  try {
    const db = getDb();
    const doc = await db.collection("conversations").doc(req.params.id).get();

    if (!doc.exists) {
      return res.status(404).json({
        success: false,
        message: "Conversation not found",
      });
    }

    res.json({
      success: true,
      conversation: {
        id: doc.id,
        ...doc.data(),
      },
    });
  } catch (error) {
    console.error("Get conversation error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

/**
 * GET /api/conversations/:id/messages
 * ดึงข้อความล่าสุดก่อน
 */
router.get("/:id/messages", async (req, res) => {
  try {
    const db = getDb();
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    const conversationRef = db.collection("conversations").doc(req.params.id);

    const conversation = await conversationRef.get();

    if (!conversation.exists) {
      return res.status(404).json({
        success: false,
        message: "Conversation not found",
      });
    }

    let query = conversationRef
      .collection("messages")
      .orderBy("createdAt", "desc")
      .limit(limit);

    if (req.query.before) {
      const cursor = await conversationRef
        .collection("messages")
        .doc(req.query.before)
        .get();

      if (!cursor.exists) {
        return res.status(400).json({
          success: false,
          message: "Invalid message cursor",
        });
      }

      query = conversationRef
        .collection("messages")
        .orderBy("createdAt", "desc")
        .startAfter(cursor)
        .limit(limit);
    }

    const snapshot = await query.get();

    const messages = snapshot.docs
      .map((doc) => ({
        id: doc.id,
        ...doc.data(),
      }))
      .reverse();

    res.json({
      success: true,
      messages,
      hasMore: snapshot.size === limit,
      nextCursor:
        snapshot.size > 0 ? snapshot.docs[snapshot.docs.length - 1].id : null,
    });
  } catch (error) {
    console.error("Get messages error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

/**
 * PATCH /api/conversations/:id/status
 */
router.patch("/:id/status", async (req, res) => {
  try {
    const { status } = req.body;

    const result = await updateConversationStatus(req.params.id, status);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error("Update status error:", error);
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
});

/**
 * PATCH /api/conversations/:id/assign
 */
router.patch("/:id/assign", async (req, res) => {
  try {
    const { staffId } = req.body;

    const result = await assignConversation(req.params.id, staffId);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error("Assign conversation error:", error);
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
});

/**
 * PATCH /api/conversations/:id/read
 */
router.patch("/:id/read", async (req, res) => {
  try {
    const result = await markConversationAsRead(req.params.id);

    res.json({ success: true, ...result });
  } catch (error) {
    console.error("Mark as read error:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});

export default router;
