import express from "express";
import crypto from "crypto";
import {
  analyzeTriage,
  saveTriageResult,
  saveTriageFailure,
} from "../services/triage.js";
import { applyTriageSafety } from "../services/triageSafety.js";
import { saveLineProfileIfMissing } from "../services/staffInbox.js";

import { generateAIResponse } from "../services/openrouter.js";
import {
  replyMessage,
  showLoadingAnimation,
  pushMessage,
} from "../services/line.js";

import { fileTypeFromBuffer } from "file-type";

import { getSupabase, getStorageBucketName } from "../config/supabase.js";

import {
  saveMessage,
  getTriageContextHistory,
  saveConversationMessage,
  updateLatestTriage,
} from "../services/conversation.js";

import {
  registerPatientIfMissing,
  getPatientInfo,
  savePatientName,
  updatePatientSymptoms,
  updatePatientDiseaseGroup,
  DISEASE_GROUPS,
  DEFAULT_DISEASE_GROUP,
} from "../services/patientInfo.js";

import { createHandover, getActiveHandover } from "../services/handover.js";

import { handlePatientFollowup } from "../services/patientFollowup.js";

const fallbackMessage =
  "ขออภัยค่ะ ขณะนี้ระบบไม่สามารถประเมินข้อความของคุณได้ " +
  "กรุณาติดต่อเจ้าหน้าที่คลินิกเพื่อขอความช่วยเหลือค่ะ " +
  "หากมีอาการรุนแรงหรือสงสัยว่าเป็นภาวะฉุกเฉิน " +
  "กรุณาติดต่อ 1669 หรือไปยังห้องฉุกเฉินทันทีค่ะ";

const patientRegistrationMessage =
  "สวัสดีค่ะ ยินดีต้อนรับสู่ TRUST Vascular Clinic 💙\n\n" +
  "เพื่อให้ทางคลินิกสามารถดูแลและติดตามข้อมูลของคุณได้อย่างเหมาะสม " +
  "รบกวนแจ้งชื่อจริงและนามสกุลของคุณค่ะ\n\n" +
  "กรุณาพิมพ์ตามรูปแบบนี้:\n" +
  "ชื่อจริง: สมชาย\n" +
  "นามสกุล: ใจดี\n\n" +
  "ขอบคุณค่ะ 😊";

const invalidPatientNameMessage =
  "ขออภัยค่ะ รบกวนแจ้งชื่อและนามสกุลตามรูปแบบนี้นะคะ\n\n" +
  "ชื่อจริง: สมชาย\n" +
  "นามสกุล: ใจดี";

const router = express.Router();

// If the patient has been inactive longer than this, start a fresh AI context.
// This does NOT delete or hide any messages from Staff Inbox.
const TRIAGE_CONTEXT_TIMEOUT_HOURS = 24;

// Verify LINE Webhook Signature
function verifyLineSignature(req) {
  const signature = req.headers["x-line-signature"];

  if (!signature || !req.rawBody) {
    return false;
  }

  const hash = crypto
    .createHmac("sha256", process.env.LINE_CHANNEL_SECRET)
    .update(req.rawBody)
    .digest("base64");

  const received = Buffer.from(signature);
  const expected = Buffer.from(hash);

  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(received, expected)
  );
}

const MAX_MEDIA_SIZE = 50 * 1024 * 1024;
const MAX_PREVIEW_SIZE = 5 * 1024 * 1024;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function downloadLineContent(messageId, options = {}) {
  const { preview = false, video = false } = options;

  const baseUrl = `https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}`;

  const headers = {
    Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`,
  };

  // LINE video content may need time to finish transcoding.
  if (video && !preview) {
    let ready = false;

    for (let attempt = 0; attempt < 15; attempt++) {
      const response = await fetch(`${baseUrl}/content/transcoding`, {
        headers,
      });

      if (!response.ok) {
        throw new Error(`LINE transcoding check failed: ${response.status}`);
      }

      const result = await response.json();

      if (result.status === "succeeded") {
        ready = true;
        break;
      }

      if (result.status === "failed") {
        throw new Error("LINE video transcoding failed");
      }

      await delay(1000);
    }

    if (!ready) {
      throw new Error("LINE video is still processing");
    }
  }

  const contentUrl = preview
    ? `${baseUrl}/content/preview`
    : `${baseUrl}/content`;

  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(contentUrl, { headers });

    if (response.status === 202) {
      await delay(1000);
      continue;
    }

    if (!response.ok) {
      throw new Error(`LINE content download failed: ${response.status}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    const maxSize = preview ? MAX_PREVIEW_SIZE : MAX_MEDIA_SIZE;

    if (!buffer.length || buffer.length > maxSize) {
      throw new Error("Media size exceeds allowed limit");
    }

    return {
      buffer,
      contentType: response.headers.get("content-type"),
    };
  }

  throw new Error("Unable to retrieve LINE media content");
}

async function uploadLineMedia({ conversationId, messageId, messageType }) {
  const supabase = getSupabase();
  const bucket = getStorageBucketName();

  const isVideo = messageType === "video";

  // Download original file from LINE.
  const original = await downloadLineContent(messageId, {
    video: isVideo,
  });

  // Validate the actual file signature.
  const detected = await fileTypeFromBuffer(original.buffer);

  const allowedTypes = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "video/mp4": "mp4",
  };

  if (!detected || !allowedTypes[detected.mime]) {
    throw new Error("Unsupported or invalid media format");
  }

  if (isVideo && detected.mime !== "video/mp4") {
    throw new Error("Invalid video format");
  }

  if (!isVideo && !detected.mime.startsWith("image/")) {
    throw new Error("Invalid image format");
  }

  const extension = allowedTypes[detected.mime];

  const storagePath = `conversations/${conversationId}/${messageId}.${extension}`;

  const uploadedPaths = [];

  try {
    // Upload original file to Supabase.
    const { error: uploadError } = await supabase.storage
      .from(bucket)
      .upload(storagePath, original.buffer, {
        contentType: detected.mime,
        upsert: false,
      });

    if (uploadError) throw uploadError;

    uploadedPaths.push(storagePath);

    let previewStoragePath = null;

    // Download LINE-generated thumbnail for video.
    if (isVideo) {
      const preview = await downloadLineContent(messageId, {
        preview: true,
      });

      const previewType = await fileTypeFromBuffer(preview.buffer);

      if (
        !previewType ||
        !["image/jpeg", "image/png"].includes(previewType.mime)
      ) {
        throw new Error("Invalid video preview image");
      }

      const previewExtension = previewType.mime === "image/png" ? "png" : "jpg";

      previewStoragePath = `conversations/${conversationId}/${messageId}-preview.${previewExtension}`;

      const { error: previewError } = await supabase.storage
        .from(bucket)
        .upload(previewStoragePath, preview.buffer, {
          contentType: previewType.mime,
          upsert: false,
        });

      if (previewError) throw previewError;

      uploadedPaths.push(previewStoragePath);
    }

    return {
      storageProvider: "supabase",
      storageBucket: bucket,
      storagePath,
      previewStoragePath,
      mimeType: detected.mime,
      fileName: `${messageId}.${extension}`,
      fileSize: original.buffer.length,
    };
  } catch (error) {
    // Clean up partial uploads.
    if (uploadedPaths.length) {
      await supabase.storage.from(bucket).remove(uploadedPaths);
    }

    throw error;
  }
}

function parsePatientName(message) {
  const firstNameMatch = message.match(/ชื่อจริง\s*[:：]\s*(.+)/);

  const lastNameMatch = message.match(/นามสกุล\s*[:：]\s*(.+)/);

  if (!firstNameMatch || !lastNameMatch) {
    return null;
  }

  const firstName = firstNameMatch[1].trim();
  const lastName = lastNameMatch[1].trim();

  if (!firstName || !lastName) {
    return null;
  }

  return {
    firstName,
    lastName,
  };
}

function parseDiseaseGroup(message) {
  const diseaseMap = {
    "เลือกกลุ่มโรค: เส้นเลือดขอด": "varicose_veins",
    "เลือกกลุ่มโรค: ฟอกไต": "dialysis",
    "เลือกกลุ่มโรค: โรคหลอดเลือดอื่นๆ": "other_vascular_disease",
  };

  return diseaseMap[message.trim()] || null;
}

router.post("/", async (req, res) => {
  // 1. Verify LINE webhook signature.
  if (!verifyLineSignature(req)) {
    return res.status(401).send("Invalid signature");
  }

  // 2. Acknowledge LINE immediately.
  res.status(200).json({ success: true });

  const events = req.body.events || [];

  console.log("Events: ", events);

  // 3. Process each event independently.
  for (const event of events) {
    // ==========================================
    // FOLLOW EVENT: USER ADDS LINE OA
    // ==========================================

    if (event.source.type === "group") {
      console.log("Skipped Line message from Group.");
      continue;
    }

    if (event.type === "follow") {
      const userId = event.source?.userId;
      const replyToken = event.replyToken;

      if (!userId) continue;

      try {
        // Create patient document only if it does not exist.
        const patient = await registerPatientIfMissing(userId);

        console.log("LINE Follow Event:", {
          userId,
          patientId: patient.patientId,
          isNew: patient.isNew,
        });

        // Send registration message only for new patients.
        if (patient.isNew && replyToken) {
          await replyMessage(replyToken, patientRegistrationMessage);
        }

        // Existing patient: do not ask for name again.
      } catch (error) {
        console.error("Patient registration error:", error);
      }

      continue;
    }

    // ==========================================
    // MESSAGE EVENT
    // ==========================================

    if (event.type !== "message") {
      continue;
    }

    const userId = event.source?.userId;
    const replyToken = event.replyToken;
    const message = event.message;

    if (!userId || !message?.id) {
      console.warn("Invalid LINE message event");
      continue;
    }

    const messageId = message.id;
    const messageType = message.type;

    try {
      await saveLineProfileIfMissing(userId);

      console.log("Received LINE message:", {
        userId,
        messageId,
        messageType,
      });

      // 4. Check active handover.
      const activeHandover = await getActiveHandover(userId);

      // ==========================================
      // IMAGE / VIDEO MESSAGE HANDLING
      // ==========================================

      if (messageType === "image" || messageType === "video") {
        // Only LINE-hosted content can be downloaded
        // through LINE Content API.
        if (message.contentProvider?.type !== "line") {
          console.warn("Unsupported external media provider", {
            userId,
            messageId,
          });

          if (replyToken && !activeHandover) {
            await replyMessage(
              replyToken,
              "ขออภัยค่ะ ไม่สามารถเปิดไฟล์นี้ได้ กรุณาส่งรูปภาพหรือวิดีโอผ่าน LINE อีกครั้งค่ะ",
            );
          }

          continue;
        }

        // 5. Download from LINE and upload to Supabase.
        const mediaMetadata = await uploadLineMedia({
          conversationId: userId,
          messageId,
          messageType,
        });

        // 6. Save media message in Firestore.
        const savedMessage = await saveConversationMessage({
          lineUserId: userId,
          messageId,
          sender: "patient",
          text: messageType === "image" ? "[Image]" : "[Video]",
          messageType,
          metadata: {
            ...mediaMetadata,
            handoverId: activeHandover?.handoverId || null,
            duration: message.duration || null,
          },
        });

        console.log("Media saved successfully:", {
          userId,
          messageId,
          messageType,
          storagePath: mediaMetadata.storagePath,
          handoverActive: !!activeHandover,
        });

        // 7. If handover is active, Staff Inbox will receive
        // the media through Firestore.
        if (activeHandover) {
          console.log(
            `[Handover] ${messageType} forwarded to staff inbox: ${userId}`,
          );

          // Do not invoke AI triage.
          continue;
        }

        // 8. Outside handover mode, do not pass binary media
        // to the existing text-only triage service.
        if (replyToken) {
          await replyMessage(
            replyToken,
            "ได้รับไฟล์ของคุณแล้วค่ะ หากต้องการให้ระบบประเมินอาการ กรุณาพิมพ์อธิบายอาการเพิ่มเติมค่ะ",
          );
        }

        continue;
      }

      // ==========================================
      // TEXT MESSAGE HANDLING
      // ==========================================

      if (messageType !== "text") {
        console.log("Unsupported message type:", messageType);
        continue;
      }

      const userMessage = message.text;

      // ==========================================
      // PATIENT FOLLOW-UP QUESTIONNAIRE
      // ==========================================

      console.log("user message", userMessage);

      const handledFollowup = await handlePatientFollowup({
        lineUserId: userId,
        messageId,
        userText: userMessage,
        replyToken,
      });

      // Do not pass questionnaire answers to AI Triage.
      if (handledFollowup) {
        continue;
      }

      // ==========================================
      // PATIENT NAME REGISTRATION
      // ==========================================

      const patientInfo = await getPatientInfo(userId);

      if (!patientInfo) {
        await registerPatientIfMissing(userId);
      } else if (!patientInfo.diseaseGroup) {
        await updatePatientDiseaseGroup({
          lineUserId: userId,
          diseaseGroup: DEFAULT_DISEASE_GROUP,
        });
      }

      // ==========================================
      // DISEASE GROUP SELECTION
      // ==========================================

      const selectedDiseaseGroup = parseDiseaseGroup(userMessage);

      if (selectedDiseaseGroup) {
        const diseaseResult = await updatePatientDiseaseGroup({
          lineUserId: userId,
          diseaseGroup: selectedDiseaseGroup,
        });

        const diseaseLabel = diseaseResult.diseaseGroupLabel;

        const confirmationMessage =
          `คุณเลือกกลุ่มโรค: ${diseaseLabel} ค่ะ\n\n` +
          "บันทึกข้อมูลเรียบร้อยแล้วค่ะ 💙";

        await saveConversationMessage({
          lineUserId: userId,
          messageId,
          sender: "patient",
          text: userMessage,
          messageType: "text",
          metadata: {
            type: "disease_group_selection",
            diseaseGroup: selectedDiseaseGroup,
          },
        });

        await saveConversationMessage({
          lineUserId: userId,
          sender: "assistant",
          text: confirmationMessage,
          metadata: {
            type: "disease_group_confirmation",
            diseaseGroup: selectedDiseaseGroup,
          },
        });

        if (replyToken) {
          await replyMessage(replyToken, confirmationMessage);
        }

        console.log("Patient disease group updated:", {
          userId,
          diseaseGroup: selectedDiseaseGroup,
          diseaseLabel,
        });

        continue;
      }

      if (patientInfo?.registrationStatus === "pending") {
        const patientName = parsePatientName(userMessage);

        // Only intercept messages that match the name format.
        // Other messages must continue to AI Triage.
        if (patientName) {
          await saveConversationMessage({
            lineUserId: userId,
            messageId,
            sender: "patient",
            text: userMessage,
            messageType: "text",
            metadata: {
              type: "patient_registration_input",
            },
          });

          await savePatientName({
            lineUserId: userId,
            firstName: patientName.firstName,
            lastName: patientName.lastName,
          });

          const confirmationMessage =
            `ขอบคุณค่ะ คุณ${patientName.firstName} ${patientName.lastName} 💙\n\n` +
            "บันทึกข้อมูลเรียบร้อยแล้วค่ะ\n" +
            "สามารถสอบถามข้อมูลหรือแจ้งอาการกับน้องทรัสต์ได้เลยนะคะ";

          await saveConversationMessage({
            lineUserId: userId,
            sender: "assistant",
            text: confirmationMessage,
            metadata: {
              type: "patient_registration",
            },
          });

          if (replyToken) {
            await replyMessage(replyToken, confirmationMessage);
          }

          continue;
        }
      }

      // If the message is not a valid name,
      // continue to the existing Handover / AI Triage flow.

      // 9. Handover mode: forward text to Staff Inbox.
      if (activeHandover) {
        await saveConversationMessage({
          lineUserId: userId,
          messageId,
          sender: "patient",
          text: userMessage,
          messageType: "text",
          metadata: {
            handoverId: activeHandover.handoverId,
          },
        });

        console.log(`[Handover] Text forwarded to staff inbox: ${userId}`);

        // Important: continue, not return.
        // Other events in the same webhook batch must be processed.
        continue;
      }

      // 10. Save incoming text.
      await saveConversationMessage({
        lineUserId: userId,
        messageId,
        sender: "patient",
        text: userMessage,
        messageType: "text",
      });

      // 11. Show loading animation.
      try {
        await showLoadingAnimation(userId, 20);
      } catch (error) {
        console.error("Loading animation error:", error);
      }

      // 12. Build AI-only context.
      // The current message is excluded by messageId because it is passed
      // separately to analyzeTriage(). Firestore messages remain untouched.
      const previousHistory = await getTriageContextHistory(userId, {
        limit: 50,
        timeoutHours: TRIAGE_CONTEXT_TIMEOUT_HOURS,
        excludeMessageId: messageId,
      });

      console.log("Triage context selected:", {
        userId,
        messageCount: previousHistory.length,
        inactivityThresholdHours: TRIAGE_CONTEXT_TIMEOUT_HOURS,
      });

      // console.log("History Context", previousHistory);

      const currentPatientInfo = await getPatientInfo(userId);

      const patientContext = {
        diseaseGroup: currentPatientInfo?.diseaseGroup || DEFAULT_DISEASE_GROUP,

        diseaseGroupLabel:
          DISEASE_GROUPS[
            currentPatientInfo?.diseaseGroup || DEFAULT_DISEASE_GROUP
          ] || "โรคหลอดเลือดอื่นๆ",
      };

      console.log("Patient Context: ", patientContext);

      // 13. Analyze patient message.
      const rawTriage = await analyzeTriage(
        userMessage,
        previousHistory,
        patientContext,
      );

      // 14. Apply backend safety rules.
      const triage = applyTriageSafety(rawTriage);

      // Update patient symptoms and triage category
      await updatePatientSymptoms({
        lineUserId: userId,
        triage,
      });

      // 15. Save triage result.
      const triageCase = await saveTriageResult({
        lineUserId: userId,
        messageId,
        userMessage,
        triage,
      });

      console.log("Triage completed:", {
        caseId: triageCase.caseId,
        category: triage.category,
        urgency: triage.urgency,
        escalation: triage.escalation.required,
        escalationReason: triage.escalation.reason,
      });

      // 15.1 Notify admin LINE group only when escalation is required.
      if (triage.escalation?.required === true) {
        try {
          const adminGroupId = process.env.LINE_ADMIN_GROUP_ID;

          if (adminGroupId) {
            const notificationMessage = [
              "🚨 ESCALATION REQUIRED - New Patient Case",
              "",
              `Case ID: ${triageCase.caseId}`,
              `Urgency: ${triage.urgency.toUpperCase()}`,
              `Category: ${triage.category}`,
              `Reason: ${triage.escalation.reason}`,
              "",
              "User Information",
              `User ID: ${userId}`,
              `First Name: ${currentPatientInfo?.firstName || "ไม่ระบุ"}`,
              `Last Name: ${currentPatientInfo?.lastName || "ไม่ระบุ"}`,
              "",
              "Action Required: Please review this case.",
              "Open the Staff Inbox for details.",
              `Web URL: ${process.env.FRONTEND_WEBSITE_URL}`,
            ].join("\n");

            await pushMessage(adminGroupId, notificationMessage);

            console.log(
              "Admin escalation notification sent:",
              triageCase.caseId,
            );
          }
        } catch (notificationError) {
          console.error("Admin LINE notification failed:", {
            caseId: triageCase.caseId,
            error: notificationError.message,
          });
        }
      }

      // 16. Create handover if required.
      const handover = await createHandover({
        caseId: triageCase.caseId,
        conversationId: userId,
        lineUserId: userId,
        triage,
      });

      console.log("Handover result:", handover);

      await updateLatestTriage({
        conversationId: userId,
        caseId: triageCase.caseId,
        category: triage.category,
        urgency: triage.urgency,
        escalationRequired: triage.escalation.required,
      });

      // 17. Save AI response.
      await saveConversationMessage({
        lineUserId: userId,
        sender: "assistant",
        text: triage.patient_reply,
        metadata: {
          triageCaseId: triageCase.caseId,
        },
      });

      // 18. Reply to LINE.
      if (replyToken) {
        await replyMessage(replyToken, triage.patient_reply);
      }
    } catch (error) {
      console.error("Webhook processing error:", {
        userId,
        messageId,
        messageType,
        error,
      });

      // Text messages retain existing triage fallback.
      if (messageType === "text" && replyToken) {
        try {
          await replyMessage(replyToken, fallbackMessage);
        } catch (replyError) {
          console.error("Fallback reply error:", replyError);

          try {
            await saveTriageFailure({
              lineUserId: userId,
              messageId,
              userMessage: message.text,
              error,
            });
          } catch (dbError) {
            console.error("Failed to save triage failure:", dbError);
          }
        }
      } else if (["image", "video"].includes(messageType) && replyToken) {
        try {
          const handover = await getActiveHandover(userId);

          if (!handover) {
            await replyMessage(
              replyToken,
              "ขออภัยค่ะ ระบบไม่สามารถรับไฟล์ของคุณได้ กรุณาลองส่งอีกครั้งค่ะ",
            );
          }
        } catch (replyError) {
          console.error("Media error reply failed:", replyError);
        }
      }
    }
  }
});

export default router;
