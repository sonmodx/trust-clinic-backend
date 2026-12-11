import { getDb } from "../config/firebase.js";
import { FieldValue } from "firebase-admin/firestore";

const HANDOVER_STATUSES = [
  "pending",
  "assigned",
  "in_progress",
  "completed",
  "cancelled",
];

export function requiresHandover(triage) {
  if (!triage) return false;

  return (
    triage.urgency === "critical" ||
    triage.urgency === "high" ||
    triage.escalation?.required === true
  );
}

/**
 * Create handover from an existing triage case.
 * Uses caseId as document ID to prevent duplicate handovers.
 */
export async function createHandover({
  caseId,
  conversationId,
  lineUserId,
  triage,
  reason,
}) {
  if (!caseId) throw new Error("caseId is required");
  if (!lineUserId) throw new Error("lineUserId is required");

  if (!requiresHandover(triage)) {
    return {
      created: false,
      reason: "Handover not required",
    };
  }
  const db = getDb();

  const handoverRef = db.collection("handovers").doc(caseId);
  const triageRef = db.collection("triageCases").doc(caseId);
  const conversationRef = db
    .collection("conversations")
    .doc(conversationId || lineUserId);

  // Notification outbox: one notification job per handover.
  const notificationRef = db.collection("handoverNotifications").doc(caseId);

  const now = FieldValue.serverTimestamp();

  return db.runTransaction(async (transaction) => {
    const existing = await transaction.get(handoverRef);

    if (existing.exists) {
      return {
        created: false,
        duplicate: true,
        handoverId: caseId,
      };
    }

    const handoverData = {
      caseId,
      conversationId: conversationId || lineUserId,
      lineUserId,

      urgency: triage.urgency || "unknown",
      category: triage.category || "other",

      reason:
        reason ||
        triage.escalation?.reason ||
        "AI triage requires human review",

      status: "pending",

      assignedTo: null,
      assignedAt: null,

      createdAt: now,
      updatedAt: now,

      completedAt: null,
      completedBy: null,

      notification: {
        status: "pending",
        channel: null,
        sentAt: null,
        error: null,
      },
    };

    transaction.set(handoverRef, handoverData);

    transaction.set(notificationRef, {
      handoverId: caseId,
      conversationId: conversationId || lineUserId,
      lineUserId,
      urgency: triage.urgency || "unknown",
      status: "pending",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });

    transaction.set(
      triageRef,
      {
        handoverStatus: "pending",
        handoverId: caseId,
        updatedAt: now,
      },
      { merge: true },
    );

    transaction.set(
      conversationRef,
      {
        handoverMode: true,
        activeHandoverId: caseId,
        status: "in_progress",
        updatedAt: now,
      },
      { merge: true },
    );

    return {
      created: true,
      duplicate: false,
      handoverId: caseId,
    };
  });
}

/**
 * List handover cases.
 */
export async function getHandovers({ status, limit = 20 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const db = getDb();

  let query = db
    .collection("handovers")
    .orderBy("createdAt", "desc")
    .limit(safeLimit);

  if (status) {
    if (!HANDOVER_STATUSES.includes(status)) {
      throw new Error("Invalid handover status");
    }

    query = db
      .collection("handovers")
      .where("status", "==", status)
      .orderBy("createdAt", "desc")
      .limit(safeLimit);
  }

  const snapshot = await query.get();

  return snapshot.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
  }));
}

/**
 * Claim a pending handover.
 * Only one staff member can claim it successfully.
 */
export async function claimHandover(handoverId, staffId) {
  if (!staffId) throw new Error("staffId is required");

  const db = getDb();
  const ref = db.collection("handovers").doc(handoverId);
  const now = FieldValue.serverTimestamp();

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);

    if (!snapshot.exists) {
      throw new Error("Handover not found");
    }

    const data = snapshot.data();

    if (data.status !== "pending") {
      throw new Error("Handover is no longer pending");
    }

    transaction.update(ref, {
      status: "assigned",
      assignedTo: staffId,
      assignedAt: now,
      updatedAt: now,
    });

    transaction.set(
      db.collection("triageCases").doc(handoverId),
      {
        handoverStatus: "assigned",
        assignedTo: staffId,
        updatedAt: now,
      },
      { merge: true },
    );

    transaction.set(
      db.collection("conversations").doc(data.conversationId),
      {
        status: "in_progress",
        assignedTo: staffId,
        assignedAt: now,
        updatedAt: now,
      },
      { merge: true },
    );
  });

  return { handoverId, assignedTo: staffId, status: "assigned" };
}

/**
 * Update handover status.
 */
export async function updateHandoverStatus({ handoverId, status, staffId }) {
  if (!HANDOVER_STATUSES.includes(status)) {
    throw new Error("Invalid handover status");
  }
  const db = getDb();
  const ref = db.collection("handovers").doc(handoverId);
  const now = FieldValue.serverTimestamp();

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);

    if (!snapshot.exists) {
      throw new Error("Handover not found");
    }

    const data = snapshot.data();

    if (
      ["assigned", "in_progress", "completed"].includes(status) &&
      data.assignedTo !== staffId
    ) {
      throw new Error("Only the assigned staff can update this handover");
    }

    if (status === "in_progress" && data.status !== "assigned") {
      throw new Error("Only assigned handovers can move to in_progress");
    }

    if (status === "completed" && data.status !== "in_progress") {
      throw new Error("Handover must be in progress before completion");
    }

    if (status === "cancelled" && data.status === "completed") {
      throw new Error("Completed handover cannot be cancelled");
    }

    const update = {
      status,
      updatedAt: now,
    };

    if (status === "completed") {
      update.completedAt = now;
      update.completedBy = staffId;
    }

    transaction.update(ref, update);

    transaction.set(
      db.collection("triageCases").doc(handoverId),
      {
        handoverStatus: status,
        updatedAt: now,
      },
      { merge: true },
    );

    if (status === "completed") {
      transaction.set(
        db.collection("conversations").doc(data.conversationId),
        {
          status: "resolved",
          resolvedAt: now,
          updatedAt: now,
        },
        { merge: true },
      );
    }
  });

  return { handoverId, status };
}

export async function getActiveHandover(lineUserId) {
  const db = getDb();
  const snapshot = await db.collection("conversations").doc(lineUserId).get();

  if (!snapshot.exists) return null;

  const conversation = snapshot.data();

  if (conversation.handoverMode !== true || !conversation.activeHandoverId) {
    return null;
  }

  return {
    conversationId: lineUserId,
    handoverId: conversation.activeHandoverId,
    assignedTo: conversation.assignedTo || null,
  };
}
