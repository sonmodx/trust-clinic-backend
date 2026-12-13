import express from "express";
import { getDb } from "../config/firebase.js";
import { FieldValue } from "firebase-admin/firestore";
import {
  saveConversationMessage,
  markConversationAsRead,
} from "../services/conversation.js";

import { fileTypeFromBuffer } from "file-type";
import { getSupabase, getStorageBucketName } from "../config/supabase.js";
import multer from "multer";
import { randomUUID } from "crypto";

import { subscribeStaffEvents } from "../services/realtime.js";

import jwt from "jsonwebtoken";

const router = express.Router();

// Real-time staff event stream
router.get("/events", (req, res) => {
  const authorization = req.headers.authorization || "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";

  try {
    if (!token) throw new Error("Missing token");

    jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({
      success: false,
      message: "Unauthorized",
    });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");

  res.flushHeaders();

  res.write("event: connected\ndata: {}\n\n");

  const unsubscribe = subscribeStaffEvents((payload) => {
    if (res.writableEnded) return;

    res.write(`event: ${payload.event}\n`);
    res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(": heartbeat\n\n");
    }
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// // SSE: GET /api/staff/events
// router.get("/events", (req, res) => {
//   res.setHeader("Content-Type", "text/event-stream");
//   res.setHeader("Cache-Control", "no-cache, no-transform");
//   res.setHeader("Connection", "keep-alive");
//   res.flushHeaders();

//   res.write("event: connected\ndata: {}\n\n");

//   const unsubscribe = subscribeStaffEvents((payload) => {
//     res.write(`event: ${payload.event}\n`);
//     res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
//   });

//   const heartbeat = setInterval(() => {
//     res.write(": heartbeat\n\n");
//   }, 25000);

//   req.on("close", () => {
//     clearInterval(heartbeat);
//     unsubscribe();
//   });
// });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ["image/jpeg", "image/png", "video/mp4"];

    if (!allowedTypes.includes(file.mimetype)) {
      return cb(new Error("Unsupported file type"));
    }

    cb(null, true);
  },
});

const previewUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
});

const mediaUrlCache = new Map();

async function getMediaSignedUrl(path) {
  if (!path) return null;

  const cached = mediaUrlCache.get(path);

  if (cached && cached.expiresAt > Date.now() + 5 * 60 * 1000) {
    return cached.url;
  }

  const { data, error } = await getSupabase()
    .storage.from(getStorageBucketName())
    .createSignedUrl(path, 60 * 60);

  if (error) throw error;

  mediaUrlCache.set(path, {
    url: data.signedUrl,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

  return data.signedUrl;
}

router.get("/conversations", async (req, res) => {
  try {
    const db = getDb();
    const snapshot = await db
      .collection("conversations")
      .where("handoverMode", "==", true)
      .orderBy("latestMessageAt", "desc")
      .limit(50)
      .get();

    const conversations = snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    }));

    res.json({
      success: true,
      conversations,
    });
  } catch (error) {
    console.error("Get staff conversations error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to load conversations",
    });
  }
});

// ==========================================
// CASE HISTORY
// GET /api/staff/case-history
// Join: triageCases + patientInfo + handovers + conversations
// ==========================================

router.get("/case-history", async (req, res) => {
  try {
    const db = getDb();

    // Limit records to avoid loading too much data
    const requestedLimit = Number.parseInt(req.query.limit, 10) || 200;

    const limit = Math.min(Math.max(requestedLimit, 1), 500);

    const statusFilter = String(req.query.status || "all").trim();

    const search = String(req.query.search || "")
      .trim()
      .toLowerCase();

    // --------------------------------------
    // 1. Get Triage Cases
    // --------------------------------------

    const casesSnapshot = await db
      .collection("triageCases")
      .where("escalation.required", "==", true)
      .orderBy("createdAt", "desc")
      .limit(limit)
      .get();

    const caseDocs = casesSnapshot.docs;

    // Collect unique LINE User IDs
    const lineUserIds = [
      ...new Set(caseDocs.map((doc) => doc.data().lineUserId).filter(Boolean)),
    ];

    // --------------------------------------
    // 2. Get Patient Information
    // --------------------------------------

    const patientSnapshots = await Promise.all(
      lineUserIds.map((id) => db.collection("patientInfo").doc(id).get()),
    );

    const patientMap = new Map(
      patientSnapshots
        .filter((doc) => doc.exists)
        .map((doc) => [doc.id, doc.data()]),
    );

    // --------------------------------------
    // 3. Get Handover Information
    // --------------------------------------

    const handoverSnapshots = await Promise.all(
      caseDocs.map((doc) => db.collection("handovers").doc(doc.id).get()),
    );

    const handoverMap = new Map(
      handoverSnapshots
        .filter((doc) => doc.exists)
        .map((doc) => [doc.id, doc.data()]),
    );

    // --------------------------------------
    // 4. Get Conversation Information
    // --------------------------------------

    const conversationSnapshots = await Promise.all(
      lineUserIds.map((id) => db.collection("conversations").doc(id).get()),
    );

    const conversationMap = new Map(
      conversationSnapshots
        .filter((doc) => doc.exists)
        .map((doc) => [doc.id, doc.data()]),
    );

    // --------------------------------------
    // Helper: Convert Timestamp to Milliseconds
    // --------------------------------------

    function timestampToMillis(value) {
      if (!value) return 0;

      if (typeof value.toDate === "function") {
        return value.toDate().getTime();
      }

      if (value._seconds !== undefined) {
        return value._seconds * 1000;
      }

      if (value.seconds !== undefined) {
        return value.seconds * 1000;
      }

      const parsed = new Date(value).getTime();

      return Number.isNaN(parsed) ? 0 : parsed;
    }

    // --------------------------------------
    // 5. Join Data
    // --------------------------------------

    let cases = caseDocs.map((doc) => {
      const item = doc.data();

      const handover = handoverMap.get(doc.id) || null;

      const patient = patientMap.get(item.lineUserId) || {};

      const conversation = conversationMap.get(item.lineUserId) || {};

      // Handover status takes priority because
      // it represents the staff workflow.
      const status =
        handover?.status ||
        item.handoverStatus ||
        item.status ||
        conversation.status ||
        "open";

      // Prefer symptoms recorded in this case.
      // Fall back to the latest patient profile.
      const symptoms =
        Array.isArray(item.symptoms) && item.symptoms.length
          ? item.symptoms
          : Array.isArray(patient.symptoms)
            ? patient.symptoms
            : [];

      const symptomText = symptoms
        .map((symptom) =>
          typeof symptom === "string"
            ? symptom
            : [symptom?.name, symptom?.severity, symptom?.duration]
                .filter(Boolean)
                .join(" · "),
        )
        .filter(Boolean)
        .join(", ");

      // Patient full name
      const fullName = [patient.firstName, patient.lastName]
        .filter(Boolean)
        .join(" ")
        .trim();

      // Find latest update timestamp
      const updateCandidates = [
        item.updatedAt,
        handover?.updatedAt,
        conversation.updatedAt,
      ].filter(Boolean);

      const latestUpdatedAt = updateCandidates.reduce((latest, value) => {
        if (!latest || timestampToMillis(value) > timestampToMillis(latest)) {
          return value;
        }

        return latest;
      }, null);

      return {
        id: doc.id,
        caseId: doc.id,

        // Patient information
        lineUserId: item.lineUserId || null,

        patientName: fullName || conversation.lineUsername || "ไม่ระบุชื่อ",

        firstName: patient.firstName || null,
        lastName: patient.lastName || null,

        diseaseGroup: patient.diseaseGroup || "other_vascular_disease",

        // Medical information
        symptoms: symptomText || item.originalMessage || "ไม่มีข้อมูลอาการ",

        category: item.category || handover?.category || "other",

        urgency: item.urgency || handover?.urgency || "unknown",

        // Case status
        status,

        escalationStatus: item.escalationStatus || null,

        // Original patient message
        originalMessage: item.originalMessage || null,

        // Timestamps
        createdAt: item.createdAt || handover?.createdAt || null,

        updatedAt: latestUpdatedAt || item.createdAt || null,

        closedAt:
          handover?.completedAt ||
          conversation.resolvedAt ||
          conversation.closedAt ||
          null,

        // Staff information
        assignedTo: handover?.assignedTo || conversation.assignedTo || null,

        completedBy: handover?.completedBy || null,

        reason: handover?.reason || item.escalation?.reason || null,
      };
    });

    // --------------------------------------
    // 6. Filter by Status
    // --------------------------------------

    if (statusFilter !== "all") {
      cases = cases.filter((item) => item.status === statusFilter);
    }

    // --------------------------------------
    // 7. Search
    // --------------------------------------

    if (search) {
      cases = cases.filter((item) =>
        [
          item.patientName,
          item.lineUserId,
          item.caseId,
          item.symptoms,
          item.category,
        ]
          .join(" ")
          .toLowerCase()
          .includes(search),
      );
    }

    // --------------------------------------
    // 8. Response
    // --------------------------------------

    res.json({
      success: true,
      total: cases.length,
      cases,
    });
  } catch (error) {
    console.error("Get case history error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to load case history",
    });
  }
});

router.get("/patient-followups", async (req, res) => {
  try {
    const db = getDb();

    const requestedLimit = Number.parseInt(req.query.limit, 10) || 200;
    const limit = Math.min(Math.max(requestedLimit, 1), 500);

    const statusFilter = String(req.query.status || "all");
    const urgencyFilter = String(req.query.urgency || "all");

    const search = String(req.query.search || "")
      .trim()
      .toLowerCase();

    const snapshot = await db
      .collection("patientFollowups")
      .orderBy("startedAt", "desc")
      .limit(limit)
      .get();

    let followups = snapshot.docs.map((doc) => {
      const item = doc.data();

      const patientName =
        [item.patient?.firstName, item.patient?.lastName]
          .filter(Boolean)
          .join(" ") || "ไม่ระบุชื่อ";

      return {
        id: doc.id,
        followupId: doc.id,

        lineUserId: item.lineUserId,

        patientName,

        procedureType: item.procedureType,
        procedureLabel: item.procedureLabel,

        status: item.status,
        urgency: item.urgency || "NO_RESPONSE",

        answers: item.answers || {},

        totalQuestions: item.totalQuestions || 5,
        answeredQuestions: item.answeredQuestions || 0,

        triage: item.triage || null,

        startedAt: item.startedAt || null,
        completedAt: item.completedAt || null,

        expiresAt: item.expiresAt || null,

        updatedAt: item.updatedAt || null,
      };
    });

    if (statusFilter !== "all") {
      followups = followups.filter((item) => item.status === statusFilter);
    }

    if (urgencyFilter !== "all") {
      followups = followups.filter((item) => item.urgency === urgencyFilter);
    }

    if (search) {
      followups = followups.filter((item) =>
        [
          item.patientName,
          item.lineUserId,
          item.followupId,
          item.procedureLabel,
          item.urgency,
        ]
          .join(" ")
          .toLowerCase()
          .includes(search),
      );
    }

    return res.json({
      success: true,
      total: followups.length,
      followups,
    });
  } catch (error) {
    console.error("Get patient follow-ups error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to load patient follow-ups",
    });
  }
});

router.get("/conversations/:id/messages", async (req, res) => {
  try {
    const db = getDb();
    const conversationRef = db.collection("conversations").doc(req.params.id);

    const conversation = await conversationRef.get();

    if (!conversation.exists) {
      return res.status(404).json({
        success: false,
        message: "Conversation not found",
      });
    }

    const snapshot = await conversationRef
      .collection("messages")
      .orderBy("createdAt", "desc")
      .limit(50)
      .get();

    const messages = await Promise.all(
      snapshot.docs.reverse().map(async (doc) => {
        const message = {
          id: doc.id,
          ...doc.data(),
        };

        if (message.metadata?.storageProvider === "supabase") {
          message.metadata = {
            ...message.metadata,
            mediaUrl: await getMediaSignedUrl(message.metadata.storagePath),
            previewImageUrl: message.metadata.previewStoragePath
              ? await getMediaSignedUrl(message.metadata.previewStoragePath)
              : null,
          };
        }

        return message;
      }),
    );
    await markConversationAsRead(req.params.id);

    res.json({
      success: true,
      messages,
    });
  } catch (error) {
    console.error("Get staff messages error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to load messages",
    });
  }
});

router.post("/conversations/:id/reply", async (req, res) => {
  try {
    const conversationId = req.params.id;
    // const staffId = req.user.uid;
    const staffId = "admin";

    const { text } = req.body;

    if (!text?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Message is required",
      });
    }

    const db = getDb();
    const conversationRef = db.collection("conversations").doc(conversationId);

    const conversationSnapshot = await conversationRef.get();

    if (!conversationSnapshot.exists) {
      return res.status(404).json({
        success: false,
        message: "Conversation not found",
      });
    }

    const conversation = conversationSnapshot.data();

    if (conversation.handoverMode !== true || !conversation.activeHandoverId) {
      return res.status(409).json({
        success: false,
        message: "Conversation is not in handover mode",
      });
    }

    const lineUserId = conversation.lineUserId;

    // Send message through LINE Push API
    const lineResponse = await fetch(
      "https://api.line.me/v2/bot/message/push",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: lineUserId,
          messages: [
            {
              type: "text",
              text: text.trim(),
            },
          ],
        }),
      },
    );

    if (!lineResponse.ok) {
      const errorText = await lineResponse.text();

      console.error("LINE Push API error:", errorText);

      return res.status(502).json({
        success: false,
        message: "Unable to send LINE message",
      });
    }

    // Save message only after LINE accepts the request
    const savedMessage = await saveConversationMessage({
      lineUserId,
      sender: "staff",
      text: text.trim(),
      staffId,
      metadata: {
        handoverId: conversation.activeHandoverId,
      },
    });

    res.json({
      success: true,
      message: savedMessage,
    });
  } catch (error) {
    console.error("Staff reply error:", error);

    res.status(500).json({
      success: false,
      message: "Unable to send message",
    });
  }
});

router.patch("/conversations/:id/close", async (req, res) => {
  try {
    const conversationId = req.params.id;
    const staffId = "admin";

    const db = getDb();
    const conversationRef = db.collection("conversations").doc(conversationId);

    let closedCount = 0;

    await db.runTransaction(async (transaction) => {
      const conversationSnapshot = await transaction.get(conversationRef);

      if (!conversationSnapshot.exists) {
        throw new Error("Conversation not found");
      }

      // Find every handover belonging to this patient.
      const handoverQuery = db
        .collection("handovers")
        .where("conversationId", "==", conversationId);

      const handoverSnapshot = await transaction.get(handoverQuery);

      const now = FieldValue.serverTimestamp();

      for (const handoverDoc of handoverSnapshot.docs) {
        const handover = handoverDoc.data();

        // Skip already completed or cancelled cases.
        if (!["pending", "assigned", "in_progress"].includes(handover.status)) {
          continue;
        }

        // Close handover.
        transaction.update(handoverDoc.ref, {
          status: "completed",
          completedAt: now,
          completedBy: staffId,
          updatedAt: now,
        });

        // Close corresponding triage case.
        transaction.set(
          db.collection("triageCases").doc(handoverDoc.id),
          {
            status: "closed",
            handoverStatus: "completed",
            escalationStatus: "completed",
            updatedAt: now,
          },
          { merge: true },
        );

        closedCount++;
      }

      // Close the entire patient conversation.
      transaction.update(conversationRef, {
        handoverMode: false,
        activeHandoverId: null,
        status: "resolved",
        resolvedAt: now,
        updatedAt: now,
        assignedTo: null,
      });
    });

    res.json({
      success: true,
      message: "Conversation and all pending cases closed successfully",
      closedCases: closedCount,
    });
  } catch (error) {
    console.error("Close conversation error:", error);

    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
});

router.get("/conversations/:id/pending-cases", async (req, res) => {
  try {
    const conversationId = req.params.id;
    const db = getDb();

    const allowedStatuses = ["pending", "assigned", "in_progress"];

    const handoverSnapshot = await db
      .collection("handovers")
      .where("conversationId", "==", conversationId)
      .get();

    const cases = await Promise.all(
      handoverSnapshot.docs
        .filter((doc) => allowedStatuses.includes(doc.data().status))
        .map(async (handoverDoc) => {
          const handover = handoverDoc.data();

          const triageDoc = await db
            .collection("triageCases")
            .doc(handoverDoc.id)
            .get();

          const triage = triageDoc.exists ? triageDoc.data() : {};

          return {
            caseId: handoverDoc.id,
            status: handover.status,
            category: triage.category || "-",
            escalationReason: triage.escalation?.reason || "-",
          };
        }),
    );

    res.json({
      success: true,
      total: cases.length,
      cases,
    });
  } catch (error) {
    console.error("Get cases for close preview error:", error);

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

router.post(
  "/conversations/:id/media",
  upload.fields([
    { name: "file", maxCount: 1 },
    { name: "previewImage", maxCount: 1 },
  ]),
  async (req, res) => {
    const uploadedPaths = [];
    const supabase = getSupabase();
    const bucket = getStorageBucketName();

    try {
      const conversationId = req.params.id;

      const file = req.files?.file?.[0];
      const previewFile = req.files?.previewImage?.[0];

      if (!file) {
        return res.status(400).json({
          success: false,
          message: "File is required",
        });
      }

      // Verify actual file signature
      const detected = await fileTypeFromBuffer(file.buffer);

      const allowedTypes = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "video/mp4": "mp4",
      };

      if (!detected || !allowedTypes[detected.mime]) {
        return res.status(400).json({
          success: false,
          message: "Unsupported or invalid file content",
        });
      }

      const mimeType = detected.mime;
      const isVideo = mimeType === "video/mp4";

      if (isVideo && (!previewFile || previewFile.size > 5 * 1024 * 1024)) {
        return res.status(400).json({
          success: false,
          message: "Video thumbnail is required (max 5 MB)",
        });
      }

      if (!isVideo && previewFile) {
        return res.status(400).json({
          success: false,
          message: "Unexpected preview image",
        });
      }

      if (isVideo) {
        const previewType = await fileTypeFromBuffer(previewFile.buffer);

        if (
          !previewType ||
          !["image/jpeg", "image/png"].includes(previewType.mime)
        ) {
          return res.status(400).json({
            success: false,
            message: "Invalid preview image",
          });
        }
      }

      // Verify conversation
      const db = getDb();

      const conversationRef = db
        .collection("conversations")
        .doc(conversationId);

      const conversationSnapshot = await conversationRef.get();

      if (!conversationSnapshot.exists) {
        return res.status(404).json({
          success: false,
          message: "Conversation not found",
        });
      }

      const conversation = conversationSnapshot.data();

      if (
        conversation.handoverMode !== true ||
        !conversation.activeHandoverId
      ) {
        return res.status(409).json({
          success: false,
          message: "Conversation is not in handover mode",
        });
      }

      const extension = allowedTypes[mimeType];

      const storagePath = `conversations/${conversationId}/${randomUUID()}.${extension}`;

      // Upload original media to Supabase Storage
      const { error: uploadError } = await supabase.storage
        .from(bucket)
        .upload(storagePath, file.buffer, {
          contentType: mimeType,
          upsert: false,
        });

      if (uploadError) throw uploadError;

      uploadedPaths.push(storagePath);

      let previewStoragePath = null;

      if (isVideo) {
        const previewExtension =
          previewFile.mimetype === "image/png" ? "png" : "jpg";

        previewStoragePath = `conversations/${conversationId}/${randomUUID()}.${previewExtension}`;

        const { error: previewError } = await supabase.storage
          .from(bucket)
          .upload(previewStoragePath, previewFile.buffer, {
            contentType: previewFile.mimetype,
            upsert: false,
          });

        if (previewError) throw previewError;

        uploadedPaths.push(previewStoragePath);
      }

      // Create short-lived signed URLs for LINE delivery
      const { data: mediaSigned, error: mediaUrlError } = await supabase.storage
        .from(bucket)
        .createSignedUrl(storagePath, 60 * 60);

      if (mediaUrlError) throw mediaUrlError;

      let previewImageUrl = null;

      if (isVideo) {
        const { data: previewSigned, error: previewUrlError } =
          await supabase.storage
            .from(bucket)
            .createSignedUrl(previewStoragePath, 60 * 60);

        if (previewUrlError) throw previewUrlError;

        previewImageUrl = previewSigned.signedUrl;
      }

      const mediaUrl = mediaSigned.signedUrl;

      // Send media to LINE
      const lineMessage = isVideo
        ? {
            type: "video",
            originalContentUrl: mediaUrl,
            previewImageUrl,
          }
        : {
            type: "image",
            originalContentUrl: mediaUrl,
            previewImageUrl: mediaUrl,
          };

      const lineResponse = await fetch(
        "https://api.line.me/v2/bot/message/push",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            to: conversationId,
            messages: [lineMessage],
          }),
        },
      );

      if (!lineResponse.ok) {
        const errorText = await lineResponse.text();
        console.error("LINE API error:", errorText);

        throw new Error("Unable to send media to LINE");
      }

      // Store Storage paths, not expiring URLs
      const savedMessage = await saveConversationMessage({
        lineUserId: conversationId,
        sender: "staff",
        text: isVideo ? "[Video]" : "[Image]",
        messageType: isVideo ? "video" : "image",
        staffId: "admin",
        metadata: {
          storageProvider: "supabase",
          storageBucket: bucket,
          storagePath,
          previewStoragePath,
          fileName: file.originalname,
          mimeType,
        },
      });

      return res.json({
        success: true,
        message: savedMessage,
      });
    } catch (error) {
      console.error("Supabase media upload error:", error);

      // Remove uploaded objects if operation fails
      if (uploadedPaths.length) {
        await supabase.storage.from(bucket).remove(uploadedPaths);
      }

      return res.status(500).json({
        success: false,
        message: "Unable to upload or send media",
      });
    }
  },
);

export default router;
