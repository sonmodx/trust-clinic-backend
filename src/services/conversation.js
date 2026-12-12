import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "../config/firebase.js";
import { publishStaffEvent } from "./realtime.js";

export async function saveMessage(userId, role, content) {
  const db = getDb();

  const conversationRef = db.collection("conversations").doc(userId);
  const messageRef = conversationRef.collection("messages").doc();

  const batch = db.batch();

  batch.set(
    conversationRef,
    {
      userId,
      platform: "line",
      updatedAt: FieldValue.serverTimestamp(),
      lastMessage: content,
    },
    { merge: true },
  );

  batch.set(messageRef, {
    role,
    content,
    createdAt: FieldValue.serverTimestamp(),
  });

  await batch.commit();
}

export async function getConversationHistory(userId, limit = 10) {
  const snapshot = await getDb()
    .collection("conversations")
    .doc(userId)
    .collection("messages")
    .orderBy("createdAt", "desc")
    .limit(limit)
    .get();

  return snapshot.docs.reverse().map((doc) => ({
    role: doc.data().sender,
    content: doc.data().text,
  }));
}

/**
 * Build context for AI Triage only.
 *
 * This is intentionally separate from getConversationHistory() and does not
 * modify/delete Firestore messages. Staff Inbox continues to read all messages.
 */
export async function getTriageContextHistory(
  userId,
  { limit = 50, timeoutHours = 24, excludeMessageId = null } = {},
) {
  const snapshot = await getDb()
    .collection("conversations")
    .doc(userId)
    .collection("messages")
    .orderBy("createdAt", "desc")
    .limit(limit)
    .get();

  const messages = snapshot.docs
    .filter((doc) => doc.id !== excludeMessageId)
    .map((doc) => {
      const data = doc.data();
      const createdAt = data.createdAt;

      let createdAtMs = null;

      if (createdAt && typeof createdAt.toMillis === "function") {
        createdAtMs = createdAt.toMillis();
      } else if (createdAt && typeof createdAt.toDate === "function") {
        createdAtMs = createdAt.toDate().getTime();
      } else if (createdAt?._seconds !== undefined) {
        createdAtMs = createdAt._seconds * 1000;
      } else if (createdAt?.seconds !== undefined) {
        createdAtMs = createdAt.seconds * 1000;
      } else if (createdAt) {
        const parsed = new Date(createdAt).getTime();
        createdAtMs = Number.isNaN(parsed) ? null : parsed;
      }

      return {
        id: doc.id,
        sender: data.sender || data.role || null,
        text: data.text || data.content || "",
        messageType: String(data.messageType || "text").toLowerCase(),
        metadata: data.metadata || {},
        createdAtMs,
      };
    })
    .reverse(); // chronological order

  // Use the most recent patient activity (including media) to detect inactivity.
  const latestPatientMessage = [...messages]
    .reverse()
    .find((message) => message.sender === "patient");

  if (latestPatientMessage?.createdAtMs) {
    const inactiveForMs = Date.now() - latestPatientMessage.createdAtMs;
    const timeoutMs = timeoutHours * 60 * 60 * 1000;

    if (inactiveForMs > timeoutMs) {
      console.log(
        `[Triage Context] Reset history for ${userId}: patient inactive for ` +
          `${Math.round(inactiveForMs / 3600000)} hours (threshold: ${timeoutHours}h).`,
      );
      return [];
    }
  }

  const excludedMetadataTypes = new Set([
    "patient_registration",
    "patient_registration_input",
    "disease_group_selection",
    "disease_group_confirmation",
  ]);

  return messages
    .filter((message) => {
      const text = String(message.text || "").trim();

      // Keep the original message in Firestore for Staff Inbox,
      // but do not include media messages in AI text context.
      if (message.messageType === "image" || message.messageType === "video") {
        return false;
      }

      // Exclude registration/onboarding events.
      if (excludedMetadataTypes.has(message.metadata?.type)) {
        return false;
      }

      // Backward compatibility: exclude older registration-name messages
      // that were saved before patient_registration_input metadata existed.
      if (/ชื่อจริง\\s*[:：]/.test(text) && /นามสกุล\\s*[:：]/.test(text)) {
        return false;
      }

      // Exclude text-only placeholders, including legacy records.
      if (/^\[(image|video)\]$/i.test(text)) {
        return false;
      }

      // Exclude empty or unsupported content.
      if (!text) return false;

      if (!["patient", "assistant", "staff", "user"].includes(message.sender)) {
        return false;
      }

      return true;
    })
    .map((message) => ({
      role:
        message.sender === "patient" || message.sender === "user"
          ? "user"
          : message.sender === "staff"
            ? "assistant"
            : "assistant",
      content: String(message.text).trim(),
    }));
}

const CONVERSATION_STATUSES = [
  "open",
  "in_progress",
  "waiting",
  "resolved",
  "closed",
];

const MESSAGE_SENDERS = ["patient", "assistant", "staff"];

// const db = getDb();

/**
 * บันทึกข้อความและอัปเดต Conversation
 *
 * ใช้ LINE messageId เป็น document ID เพื่อช่วยป้องกัน
 * การบันทึกข้อความซ้ำเมื่อ LINE retry webhook
 */
export async function saveConversationMessage({
  lineUserId,
  messageId,
  sender,
  text,
  messageType = "text",
  staffId = null,
  metadata = {},
}) {
  if (!lineUserId) throw new Error("lineUserId is required");
  if (!MESSAGE_SENDERS.includes(sender)) {
    throw new Error("Invalid message sender");
  }

  const db = getDb();
  const conversationRef = db.collection("conversations").doc(lineUserId);

  const messageRef = messageId
    ? conversationRef.collection("messages").doc(messageId)
    : conversationRef.collection("messages").doc();

  const now = FieldValue.serverTimestamp();

  const result = await db.runTransaction(async (transaction) => {
    const existingMessage = await transaction.get(messageRef);

    // LINE อาจส่ง webhook event เดิมซ้ำ
    if (existingMessage.exists) {
      return {
        conversationId: lineUserId,
        messageId: messageRef.id,
        duplicate: true,
      };
    }

    const conversationSnapshot = await transaction.get(conversationRef);
    const isNewConversation = !conversationSnapshot.exists;

    const currentData = conversationSnapshot.data() || {};

    const updateData = {
      lineUserId,
      latestMessage: text || `[${messageType}]`,
      latestMessageAt: now,
      latestMessageBy: sender,
      updatedAt: now,
    };

    if (isNewConversation) {
      updateData.status = "open";
      updateData.assignedTo = null;
      updateData.assignedAt = null;
      updateData.unreadCount = sender === "patient" ? 1 : 0;
      updateData.createdAt = now;
    } else if (sender === "patient") {
      updateData.unreadCount = FieldValue.increment(1);

      // ถ้าเคยปิดหรือแก้ไขแล้ว แต่ผู้ป่วยทักมาใหม่
      // ให้กลับมาเป็น open เพื่อให้เจ้าหน้าที่ตรวจสอบ
      if (
        currentData.status === "resolved" ||
        currentData.status === "closed"
      ) {
        updateData.status = "open";
        updateData.resolvedAt = null;
        updateData.closedAt = null;
      }
    }

    transaction.set(conversationRef, updateData, { merge: true });

    transaction.set(messageRef, {
      messageId: messageRef.id,
      sender,
      messageType,
      text: text || null,
      staffId,
      readByStaff: sender !== "patient",
      metadata,
      createdAt: now,
    });

    return {
      conversationId: lineUserId,
      messageId: messageRef.id,
      duplicate: false,
    };
  });
  // Publish real-time events only after successful Firestore commit.
  if (!result.duplicate) {
    publishStaffEvent("message.created", {
      conversationId: lineUserId,
      messageId: result.messageId,
      sender,
    });

    // publishStaffEvent("conversation.updated", {
    //   conversationId: lineUserId,
    // });
  }

  return result;
}

/**
 * เปลี่ยนสถานะ Conversation
 */
export async function updateConversationStatus(conversationId, status) {
  if (!CONVERSATION_STATUSES.includes(status)) {
    throw new Error("Invalid conversation status");
  }
  const db = getDb();

  const ref = db.collection("conversations").doc(conversationId);
  const snapshot = await ref.get();

  if (!snapshot.exists) {
    throw new Error("Conversation not found");
  }

  const now = FieldValue.serverTimestamp();

  const updateData = {
    status,
    updatedAt: now,
  };

  if (status === "resolved") {
    updateData.resolvedAt = now;
    updateData.closedAt = null;
  } else if (status === "closed") {
    updateData.closedAt = now;
  } else {
    updateData.resolvedAt = null;
    updateData.closedAt = null;
  }

  await ref.update(updateData);

  return { conversationId, status };
}

/**
 * กำหนดเจ้าหน้าที่รับผิดชอบ
 */
export async function assignConversation(conversationId, staffId) {
  if (!staffId) throw new Error("staffId is required");
  const db = getDb();

  const ref = db.collection("conversations").doc(conversationId);
  const snapshot = await ref.get();

  if (!snapshot.exists) {
    throw new Error("Conversation not found");
  }

  await ref.update({
    assignedTo: staffId,
    assignedAt: FieldValue.serverTimestamp(),
    status: "in_progress",
    updatedAt: FieldValue.serverTimestamp(),
  });

  return { conversationId, assignedTo: staffId };
}

/**
 * ทำเครื่องหมายว่าเจ้าหน้าที่อ่านบทสนทนาแล้ว
 */
export async function markConversationAsRead(conversationId) {
  const db = getDb();
  const conversationRef = db.collection("conversations").doc(conversationId);

  const messagesRef = conversationRef.collection("messages");

  const unreadSnapshot = await messagesRef
    .where("sender", "==", "patient")
    .where("readByStaff", "==", false)
    .get();

  const batch = db.batch();

  unreadSnapshot.docs.forEach((doc) => {
    batch.update(doc.ref, { readByStaff: true });
  });

  batch.update(conversationRef, {
    unreadCount: 0,
    // updatedAt: FieldValue.serverTimestamp(),
  });

  await batch.commit();

  return { conversationId, markedRead: unreadSnapshot.size };
}

/**
 * เชื่อมผล Triage ล่าสุดเข้ากับ Conversation
 */
export async function updateLatestTriage({
  conversationId,
  caseId,
  category,
  urgency,
  escalationRequired,
}) {
  const db = getDb();
  const ref = db.collection("conversations").doc(conversationId);

  await ref.set(
    {
      latestTriage: {
        caseId,
        category,
        urgency,
        escalationRequired,
      },
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
}
