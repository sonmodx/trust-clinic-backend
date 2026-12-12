import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getDb } from "../config/firebase.js";
import { replyMessageWithQuickReplies, pushMessage } from "./line.js";
import { saveConversationMessage } from "./conversation.js";
import { getPatientInfo } from "./patientInfo.js";
import { createHandover } from "./handover.js";

const COLLECTION = "patientFollowups";
const TIMEOUT_MS = 60 * 60 * 1000;

export const PROCEDURES = {
  avf_avg_creation: {
    label: "AVF/AVG Creation",
    questions: [
      {
        id: "q1",
        text: "มีเลือดออกจากแผลหรือไม่?",
        options: ["ไม่มี", "มีแต่หยุดแล้ว", "เลือดออกไม่หยุด"],
      },
      {
        id: "q2",
        text: "มือข้างที่ผ่าตัดมีอาการเย็น ซีด ชา อ่อนแรง หรือปวดผิดปกติหรือไม่?",
        options: ["ไม่มี", "มีเล็กน้อย", "เกิดขึ้นกะทันหันหรือรุนแรงขึ้น"],
      },
      {
        id: "q3",
        text: "ยังคลำการสั่นของเส้นฟอกไตได้หรือไม่?",
        options: ["ได้", "เบาลง", "ไม่ได้", "ไม่แน่ใจ"],
      },
      {
        id: "q4",
        text: "ระดับความปวดบริเวณแผลหรือแขนเท่าไหร่?",
        options: Array.from({ length: 11 }, (_, i) => String(i)),
      },
      {
        id: "q5",
        text: "มีแขนบวมมากขึ้น แผลแดง ร้อน มีหนอง หรือมีไข้หรือไม่?",
        options: ["ไม่มี", "มี"],
        requireDetail: true,
      },
    ],
  },

  pta_thrombectomy: {
    label: "PTA / Thrombectomy",
    questions: [
      {
        id: "q1",
        text: "มีเลือดออกหรือก้อนบวมโตขึ้นบริเวณที่ทำหัตถการหรือไม่?",
        options: [
          "ไม่มี",
          "มีเล็กน้อยและคงที่",
          "เลือดออกไม่หยุดหรือก้อนบวมโตเร็ว",
        ],
      },
      {
        id: "q2",
        text: "มีอาการมือเย็น ซีด ชา อ่อนแรง หรือปวดรุนแรงผิดปกติหรือไม่?",
        options: ["ไม่มี", "มีเล็กน้อย", "เกิดขึ้นกะทันหันหรือรุนแรงขึ้น"],
      },
      {
        id: "q3",
        text: "ยังคลำการสั่นของเส้นฟอกไตได้หรือไม่?",
        options: ["ได้", "เบาลง", "ไม่ได้", "ไม่แน่ใจ"],
      },
      {
        id: "q4",
        text: "หลังการรักษาสามารถใช้เส้นฟอกไตและฟอกไตได้ตามปกติหรือไม่?",
        options: [
          "ปกติ",
          "แทงยากหรือฟอกไม่ครบ",
          "ใช้เส้นไม่ได้",
          "ยังไม่ได้ฟอกไต",
        ],
      },
      {
        id: "q5",
        text: "มีอาการปวดเพิ่มขึ้น แขนบวม แผลแดง มีหนอง หรือมีไข้หรือไม่?",
        options: ["ไม่มี", "มี"],
        requireDetail: true,
      },
    ],
  },

  foam_sclerotherapy: {
    label: "Foam Sclerotherapy",
    questions: [
      {
        id: "q1",
        text: "มีอาการหายใจเหนื่อย เจ็บหน้าอก หรือเป็นลมหรือไม่?",
        options: ["ไม่มี", "มี"],
      },
      {
        id: "q2",
        text: "มีอาการตามัวเฉียบพลัน พูดไม่ชัด หรือแขนขาอ่อนแรงหรือไม่?",
        options: ["ไม่มี", "มี"],
      },
      {
        id: "q3",
        text: "ขาข้างที่รักษามีอาการบวมมากขึ้นผิดปกติหรือไม่?",
        options: ["ไม่บวม", "บวมเล็กน้อย", "บวมมากขึ้น"],
      },
      {
        id: "q4",
        text: "ระดับความปวดบริเวณที่รักษาเท่าไหร่?",
        options: Array.from({ length: 11 }, (_, i) => String(i)),
      },
      {
        id: "q5",
        text: "มีรอยแดง ร้อน ก้อนแข็งที่ปวดมาก แผลพุพอง หรือผิวหนังคล้ำดำผิดปกติหรือไม่?",
        options: ["ไม่มี", "มี"],
        requireDetail: true,
      },
    ],
  },

  arterial_revascularization: {
    label: "Arterial Revascularization",
    questions: [
      {
        id: "q1",
        text: "มีเลือดออกจากแผลหรือก้อนบวมโตขึ้นบริเวณที่ทำหัตถการหรือไม่?",
        options: [
          "ไม่มี",
          "มีเล็กน้อยและคงที่",
          "เลือดออกไม่หยุดหรือก้อนบวมโตเร็ว",
        ],
      },
      {
        id: "q2",
        text: "มีอาการเท้าเย็น ซีด ชา ขยับนิ้วเท้าลำบาก หรือปวดขารุนแรงขึ้นกะทันหันหรือไม่?",
        options: ["ไม่มี", "มี"],
      },
      {
        id: "q3",
        text: "มีอาการหายใจเหนื่อยเฉียบพลัน เจ็บหน้าอก หรือเป็นลมหรือไม่?",
        options: ["ไม่มี", "มี"],
      },
      {
        id: "q4",
        text: "ระดับความปวดขาหรือเท้าขณะพักเท่าไหร่?",
        options: Array.from({ length: 11 }, (_, i) => String(i)),
      },
      {
        id: "q5",
        text: "มีขาบวมมากขึ้น แผลแดง มีหนอง มีไข้ หรือเนื้อดำบริเวณเท้าเพิ่มขึ้นหรือไม่?",
        options: ["ไม่มี", "มี"],
        requireDetail: true,
      },
    ],
  },

  wound_care: {
    label: "Wound Care",
    questions: [
      {
        id: "q1",
        text: "มีไข้ หนาวสั่น ซึมลง หรืออ่อนเพลียผิดปกติหรือไม่?",
        options: ["ไม่มี", "มีไข้หรือหนาวสั่น", "ซึมลงหรืออาการทรุดลงมาก"],
      },
      {
        id: "q2",
        text: "มีอาการเท้าเย็น ซีด ชา ขยับนิ้วเท้าลำบาก หรือปวดเท้ารุนแรงขึ้นกะทันหันหรือไม่?",
        options: ["ไม่มี", "มี"],
      },
      {
        id: "q3",
        text: "ระดับความปวดแผลเท่าไหร่?",
        options: Array.from({ length: 11 }, (_, i) => String(i)),
      },
      {
        id: "q4",
        text: "ขนาดแผลและเนื้อดำเปลี่ยนแปลงอย่างไรเมื่อเทียบกับครั้งก่อน?",
        options: ["ดีขึ้น", "เท่าเดิม", "แผลใหญ่ขึ้น", "เนื้อดำเพิ่มขึ้น"],
      },
      {
        id: "q5",
        text: "มีหนอง กลิ่นผิดปกติ ผิวหนังรอบแผลแดง หรือบวมมากขึ้นหรือไม่?",
        options: ["ไม่มี", "มี"],
        requireDetail: true,
      },
    ],
  },
};

export const PROCEDURE_OPTIONS = [
  { label: "สร้างเส้นฟอกไต (AVF/AVG)", value: "avf_avg_creation" },
  {
    label: "แก้ไขเส้นฟอกไตตีบ/ตัน (PTA/Thrombectomy)",
    value: "pta_thrombectomy",
  },
  {
    label: "ฉีดรักษาเส้นเลือดขอด (Foam Sclerotherapy)",
    value: "foam_sclerotherapy",
  },
  {
    label: "รักษาหลอดเลือดแดงตีบ (Arterial Revascularization)",
    value: "arterial_revascularization",
  },
  { label: "ติดตามแผลเบาหวาน/แผลเรื้อรัง (Wound Care)", value: "wound_care" },
];

function procedurePrompt() {
  return {
    text: "กรุณาเลือกประเภทหัตถการที่คุณได้รับการรักษามาค่ะ",
    options: PROCEDURE_OPTIONS.map((item) => item.label),
  };
}

function questionPrompt(procedureType, index) {
  const question = PROCEDURES[procedureType].questions[index];

  return {
    text: `${index + 1}/5 ${question.text}`,
    options: question.options,
  };
}

async function sendPrompt(replyToken, prompt) {
  await replyMessageWithQuickReplies(replyToken, prompt.text, prompt.options);
}

async function getActiveFollowup(lineUserId) {
  const db = getDb();

  const snapshot = await db
    .collection(COLLECTION)
    .where("lineUserId", "==", lineUserId)
    .where("status", "==", "in_progress")
    .get();

  const docs = snapshot.docs.sort((a, b) => {
    const aTime = a.data().startedAt?.toMillis?.() || 0;
    const bTime = b.data().startedAt?.toMillis?.() || 0;
    return bTime - aTime;
  });

  return docs.length ? docs[0] : null;
}

async function createFollowup(lineUserId) {
  const db = getDb();
  const patient = await getPatientInfo(lineUserId);

  const ref = db.collection(COLLECTION).doc();

  const expiresAt = Timestamp.fromMillis(Date.now() + TIMEOUT_MS);

  await ref.set({
    lineUserId,

    patient: {
      firstName: patient?.firstName || null,
      lastName: patient?.lastName || null,
    },

    procedureType: null,
    procedureLabel: null,

    status: "in_progress",
    urgency: null,

    step: "procedure",
    currentQuestionIndex: 0,

    answers: {},

    totalQuestions: 5,
    answeredQuestions: 0,

    startedAt: FieldValue.serverTimestamp(),
    completedAt: null,
    expiresAt,

    triage: null,

    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });

  return ref;
}

export function evaluateFollowup(procedureType, answers) {
  const get = (id) => answers[id]?.answer;

  const redReasons = [];
  const yellowReasons = [];

  const uncontrolledBleeding = [
    "เลือดออกไม่หยุด",
    "เลือดออกไม่หยุดหรือก้อนบวมโตเร็ว",
  ];

  const suddenIschemia = ["เกิดขึ้นกะทันหันหรือรุนแรงขึ้น"];

  const accessNotNormal = ["เบาลง", "ไม่ได้", "ไม่แน่ใจ"];

  switch (procedureType) {
    case "avf_avg_creation":
      if (uncontrolledBleeding.includes(get("q1"))) {
        redReasons.push("เลือดออกไม่หยุด");
      }

      if (suddenIschemia.includes(get("q2"))) {
        redReasons.push("สงสัยภาวะขาดเลือดเฉียบพลัน");
      }

      if (get("q2") === "มีเล็กน้อย") {
        yellowReasons.push("มีอาการผิดปกติที่มือข้างผ่าตัด");
      }

      if (accessNotNormal.includes(get("q3"))) {
        yellowReasons.push("Thrill ลดลง ไม่พบ หรือไม่แน่ใจ");
      }

      if (get("q5") === "มี") {
        yellowReasons.push("สงสัยแผลติดเชื้อหรือแขนบวม");
      }
      break;

    case "pta_thrombectomy":
      if (uncontrolledBleeding.includes(get("q1"))) {
        redReasons.push("เลือดออกไม่หยุดหรือก้อนบวมโตเร็ว");
      }

      if (suddenIschemia.includes(get("q2"))) {
        redReasons.push("สงสัยภาวะขาดเลือดเฉียบพลัน");
      }

      if (get("q1") === "มีเล็กน้อยและคงที่") {
        yellowReasons.push("มีเลือดออกหรือก้อนบวมบริเวณหัตถการ");
      }

      if (get("q2") === "มีเล็กน้อย") {
        yellowReasons.push("มีอาการผิดปกติที่มือ");
      }

      if (accessNotNormal.includes(get("q3"))) {
        yellowReasons.push("Thrill ลดลง ไม่พบ หรือไม่แน่ใจ");
      }

      if (["แทงยากหรือฟอกไม่ครบ", "ใช้เส้นไม่ได้"].includes(get("q4"))) {
        yellowReasons.push("เส้นฟอกไตใช้งานผิดปกติ");
      }

      if (get("q5") === "มี") {
        yellowReasons.push("สงสัยการติดเชื้อหรืออาการบวมเพิ่มขึ้น");
      }
      break;

    case "foam_sclerotherapy":
      if (get("q1") === "มี") {
        redReasons.push("หายใจเหนื่อย เจ็บหน้าอก หรือเป็นลม");
      }

      if (get("q2") === "มี") {
        redReasons.push("สงสัยอาการทางระบบประสาทเฉียบพลัน");
      }

      if (get("q3") === "บวมมากขึ้น") {
        yellowReasons.push("ขาบวมมากขึ้นผิดปกติ");
      }

      if (get("q5") === "มี") {
        yellowReasons.push("มีความผิดปกติบริเวณผิวหนังที่รักษา");
      }
      break;

    case "arterial_revascularization":
      if (uncontrolledBleeding.includes(get("q1"))) {
        redReasons.push("เลือดออกไม่หยุดหรือก้อนบวมโตเร็ว");
      }

      if (get("q2") === "มี") {
        redReasons.push("สงสัยภาวะขาขาดเลือดเฉียบพลัน");
      }

      if (get("q3") === "มี") {
        redReasons.push("หายใจเหนื่อย เจ็บหน้าอก หรือเป็นลม");
      }

      if (get("q1") === "มีเล็กน้อยและคงที่") {
        yellowReasons.push("มีเลือดออกหรือก้อนบวมบริเวณหัตถการ");
      }

      if (get("q5") === "มี") {
        yellowReasons.push("มีอาการบวม ติดเชื้อ หรือเนื้อดำเพิ่มขึ้น");
      }
      break;

    case "wound_care":
      if (get("q1") === "ซึมลงหรืออาการทรุดลงมาก") {
        redReasons.push("สงสัยการติดเชื้อรุนแรงหรืออาการทรุดลง");
      }

      if (get("q2") === "มี") {
        redReasons.push("สงสัยภาวะขาดเลือดเฉียบพลัน");
      }

      if (get("q1") === "มีไข้หรือหนาวสั่น") {
        yellowReasons.push("มีไข้หรือหนาวสั่น");
      }

      if (["แผลใหญ่ขึ้น", "เนื้อดำเพิ่มขึ้น"].includes(get("q4"))) {
        yellowReasons.push("แผลใหญ่ขึ้นหรือเนื้อดำเพิ่มขึ้น");
      }

      if (get("q5") === "มี") {
        yellowReasons.push("สงสัยการติดเชื้อบริเวณแผล");
      }
      break;
  }

  if (redReasons.length) {
    return {
      level: "RED",
      reasons: [...new Set(redReasons)],
      escalationRequired: true,
      escalationTarget: ["nurse_coordinator", "doctor"],
    };
  }

  if (yellowReasons.length) {
    return {
      level: "YELLOW",
      reasons: [...new Set(yellowReasons)],
      escalationRequired: true,
      escalationTarget: ["nurse_coordinator", "doctor"],
    };
  }

  return {
    level: "GREEN",
    reasons: [],
    escalationRequired: false,
    escalationTarget: [],
  };
}

async function savePromptMessage(lineUserId, prompt, followupId) {
  await saveConversationMessage({
    lineUserId,
    sender: "assistant",
    text: prompt.text,
    metadata: {
      type: "patient_followup_question",
      followupId,
    },
  });
}

async function askProcedure(replyToken, lineUserId, followupId) {
  const prompt = procedurePrompt();

  await savePromptMessage(lineUserId, prompt, followupId);
  await sendPrompt(replyToken, prompt);
}

async function askQuestion(
  replyToken,
  lineUserId,
  followupId,
  procedureType,
  index,
) {
  const prompt = questionPrompt(procedureType, index);

  await savePromptMessage(lineUserId, prompt, followupId);
  await sendPrompt(replyToken, prompt);
}

function getProcedureFromLabel(label) {
  return PROCEDURE_OPTIONS.find((item) => item.label === label)?.value || null;
}

async function notifyFollowupTeam({
  followupId,
  lineUserId,
  patientName,
  procedureLabel,
  triage,
}) {
  const adminGroupId = process.env.LINE_ADMIN_GROUP_ID;

  if (!adminGroupId) {
    console.warn("LINE_ADMIN_GROUP_ID is not configured");
    return;
  }

  const message = [
    `🚨 PATIENT FOLLOW-UP: ${triage.level}`,
    "",
    `Follow-up ID: ${followupId}`,
    `Patient: ${patientName}`,
    `LINE ID: ${lineUserId}`,
    `Procedure: ${procedureLabel}`,
    "",
    "Warning signs:",
    ...triage.reasons.map((reason) => `- ${reason}`),
    "",
    "Please review Patient Follow-up Dashboard.",
  ].join("\n");

  await pushMessage(adminGroupId, message);
}

async function ensureFollowupEscalationCase({
  ref,
  lineUserId,
  patient,
  procedure,
  answers,
  triage,
}) {
  if (!triage.escalationRequired) return;

  const db = getDb();

  const caseId = `followup_${ref.id}`;
  const conversationRef = db.collection("conversations").doc(lineUserId);
  const caseRef = db.collection("triageCases").doc(caseId);

  // Create the conversation if it does not exist.
  await db.runTransaction(async (transaction) => {
    const conversationSnap = await transaction.get(conversationRef);
    const caseSnap = await transaction.get(caseRef);

    if (!conversationSnap.exists) {
      transaction.set(conversationRef, {
        lineUserId,
        status: "open",
        handoverMode: false,
        activeHandoverId: null,
        assignedTo: null,
        unreadCount: 0,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    // Prevent duplicate cases for the same follow-up.
    if (!caseSnap.exists) {
      const reasons = Array.isArray(triage.reasons)
        ? triage.reasons.join(", ")
        : "Follow-up requires medical staff review";

      transaction.set(caseRef, {
        conversationId: lineUserId,
        lineUserId,
        sourceType: "patient_followup",
        sourceFollowupId: ref.id,
        patientName: patient?.fullName || null,
        category: procedure.label,

        symptoms: Object.values(answers).map((item) => ({
          name: item.question,
          severity: item.answer,
          duration: item.detail || "",
        })),

        urgency: triage.level === "RED" ? "critical" : "high",

        escalation: {
          required: true,
          reason: reasons,
          target: "medical_staff",
        },

        originalMessage: "Patient Follow-up Questionnaire",
        status: "open",
        escalationStatus: "pending",

        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  });

  // Create Admin Handover.
  const reasons = Array.isArray(triage.reasons)
    ? triage.reasons.join(", ")
    : "Follow-up requires medical staff review";

  const urgency = triage.level === "RED" ? "critical" : "high";

  const handover = await createHandover({
    caseId,
    conversationId: lineUserId,
    lineUserId,
    triage: {
      urgency,
      category: procedure.label,
      escalation: {
        required: true,
        reason: reasons,
        target: "medical_staff",
      },
    },
    reason: reasons,
  });

  // Link Case, Handover and Conversation.
  await caseRef.set(
    {
      conversationId: lineUserId,
      handoverId: caseId,
      escalationStatus: "pending",
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  await ref.set(
    {
      adminCaseId: caseId,
      conversationId: lineUserId,
      handoverId: caseId,
      escalationStatus: "created",
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  console.log("[PatientFollowup] Admin handover created:", {
    caseId,
    conversationId: lineUserId,
    handoverId: handover.handoverId,
  });

  await conversationRef.set(
    {
      handoverMode: true,
      activeHandoverId: caseId,
      latestMessage: "Patient Follow-up requires medical review",
      latestMessageBy: "assistant",
      latestMessageAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      latestTriage: {
        caseId: caseId,
        category: procedure.label,
        escalationRequired: true,
        urgency: urgency,
      },
    },
    { merge: true },
  );

  return {
    created: true,
    caseId,
    conversationId: lineUserId,
    handoverId: caseId,
  };
}

async function finishFollowup({
  ref,
  replyToken,
  lineUserId,
  patient,
  procedure,
  answers,
  answeredQuestions,
  triage,
}) {
  const db = getDb();

  const status = {
    RED: "emergency",
    YELLOW: "urgent",
    GREEN: "completed",
  }[triage.level];

  const patientName =
    [patient?.firstName, patient?.lastName].filter(Boolean).join(" ") ||
    "ไม่ระบุชื่อ";

  const update = {
    status,
    urgency: triage.level,

    answers,
    answeredQuestions,

    triage,

    completedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  await ref.update(update);

  // Create Case and Handover for RED / YELLOW.
  if (triage.escalationRequired === true) {
    try {
      await ensureFollowupEscalationCase({
        ref,
        lineUserId,
        patient,
        procedure,
        answers,
        triage,
      });

      // Notify Admin only after Case and Handover exist.
      await notifyFollowupTeam({
        followupId: ref.id,
        lineUserId,
        patientName,
        procedureLabel: procedure.label,
        triage,
      });
    } catch (error) {
      console.error(
        "[PatientFollowup] Failed to create escalation case:",
        error,
      );
    }
  }

  let patientReply;

  if (triage.level === "RED") {
    patientReply =
      "จากอาการที่คุณแจ้ง อาจเป็นภาวะฉุกเฉินค่ะ\n\n" +
      "กรุณาไปห้องฉุกเฉินทันที หรือโทร 1669 " +
      "ไม่ต้องรอกรอกแบบสอบถามต่อหรือรอเจ้าหน้าที่ตอบกลับค่ะ";
  } else if (triage.level === "YELLOW") {
    patientReply =
      "จากข้อมูลที่คุณแจ้ง พบอาการที่ควรได้รับการประเมินโดยทีมรักษาโดยเร็วค่ะ\n\n" +
      "กรุณาติดต่อ Nurse Coordinator หรือทีมรักษาทันที " +
      "หากติดต่อไม่ได้ ให้ไปโรงพยาบาลตามความเร่งด่วนของอาการค่ะ";
  } else {
    patientReply =
      "ขอบคุณที่ตอบแบบสอบถามติดตามอาการครบแล้วค่ะ\n\n" +
      "ระบบบันทึกข้อมูลเรียบร้อยแล้ว กรุณาติดตามตามแผนการรักษาของแพทย์นะคะ\n\n" +
      "การประเมินนี้ไม่ได้ยืนยันว่าไม่มีภาวะแทรกซ้อนค่ะ";
  }

  await saveConversationMessage({
    lineUserId,
    sender: "assistant",
    text: patientReply,
    metadata: {
      type: "patient_followup_result",
      followupId: ref.id,
      urgency: triage.level,
    },
  });

  if (replyToken) {
    await replyMessageWithQuickReplies(replyToken, patientReply, []);
  }

  return {
    followupId: ref.id,
    status,
    urgency: triage.level,
  };
}

export async function startPatientFollowup({
  lineUserId,
  messageId,
  userText = "ติดตามหลังรักษา",
  replyToken,
}) {
  const ref = await createFollowup(lineUserId);

  await saveConversationMessage({
    lineUserId,
    messageId,
    sender: "patient",
    text: userText,
    metadata: {
      type: "patient_followup_start",
      followupId: ref.id,
    },
  });

  await askProcedure(replyToken, lineUserId, ref.id);

  return ref.id;
}

export async function handlePatientFollowup({
  lineUserId,
  messageId,
  userText,
  replyToken,
}) {
  const text = String(userText || "").trim();

  // Rich Menu trigger
  if (text === "ติดตามหลังรักษา") {
    const existing = await getActiveFollowup(lineUserId);

    if (existing) {
      await existing.ref.update({
        status: "incomplete",
        incompleteReason: "restarted_by_patient",
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    await startPatientFollowup({
      lineUserId,
      messageId,
      userText: text,
      replyToken,
    });

    return true;
  }

  let active = await getActiveFollowup(lineUserId);

  // If the previous questionnaire expired, close it and restart.
  if (active) {
    const expiresAt = active.data().expiresAt?.toMillis?.() || 0;

    if (expiresAt <= Date.now()) {
      await active.ref.update({
        status: "incomplete",
        urgency: null,
        incompleteReason: "timeout",
        completedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        triage: {
          level: "NO_RESPONSE",
          escalationRequired: true,
          escalationTarget: ["nurse_coordinator"],
          reasons: ["ผู้ป่วยตอบแบบสอบถามไม่ครบภายใน 1 ชั่วโมง"],
        },
      });

      active = null;
    }
  }

  // If the scheduler already closed the previous session,
  // restart from the first question on the next patient message.
  if (!active) {
    const db = getDb();

    const snapshot = await db
      .collection(COLLECTION)
      .where("lineUserId", "==", lineUserId)
      .where("status", "==", "incomplete")
      .get();

    const pendingRestart = snapshot.docs
      .filter((doc) => doc.data().restartPromptSent !== true)
      .sort((a, b) => {
        const aTime = a.data().startedAt?.toMillis?.() || 0;
        const bTime = b.data().startedAt?.toMillis?.() || 0;
        return bTime - aTime;
      })[0];

    if (pendingRestart) {
      await pendingRestart.ref.update({
        restartPromptSent: true,
      });

      await startPatientFollowup({
        lineUserId,
        messageId,
        userText: text,
        replyToken,
      });

      return true;
    }

    return false;
  }

  const ref = active.ref;
  const data = active.data();

  await saveConversationMessage({
    lineUserId,
    messageId,
    sender: "patient",
    text,
    metadata: {
      type: "patient_followup_answer",
      followupId: ref.id,
    },
  });

  // Step 1: Choose procedure.
  if (data.step === "procedure") {
    const procedureType = getProcedureFromLabel(text);

    if (!procedureType) {
      await askProcedure(replyToken, lineUserId, ref.id);
      return true;
    }

    const procedure = PROCEDURES[procedureType];

    await ref.update({
      procedureType,
      procedureLabel: procedure.label,
      step: "questions",
      currentQuestionIndex: 0,
      updatedAt: FieldValue.serverTimestamp(),
    });

    await askQuestion(replyToken, lineUserId, ref.id, procedureType, 0);

    return true;
  }

  // Step 2: Answer questions.
  const procedureType = data.procedureType;
  const procedure = PROCEDURES[procedureType];

  if (!procedure) {
    throw new Error("Invalid follow-up procedure");
  }

  const index = data.currentQuestionIndex;
  const question = procedure.questions[index];

  if (!question) {
    throw new Error("Invalid follow-up question index");
  }

  const answers = { ...data.answers };

  // Handle free-text details.
  if (data.awaitingDetail === true) {
    answers[question.id] = {
      question: question.text,
      answer: data.pendingAnswer,
      detail: text,
    };
  } else {
    if (!question.options.includes(text)) {
      await askQuestion(replyToken, lineUserId, ref.id, procedureType, index);
      return true;
    }

    // For questions requiring additional symptoms.
    if (question.requireDetail && text === "มี") {
      await ref.update({
        awaitingDetail: true,
        pendingAnswer: text,
        updatedAt: FieldValue.serverTimestamp(),
      });

      const detailPrompt = "กรุณาระบุอาการที่พบเพิ่มเติมค่ะ";

      await saveConversationMessage({
        lineUserId,
        sender: "assistant",
        text: detailPrompt,
        metadata: {
          type: "patient_followup_detail",
          followupId: ref.id,
        },
      });

      if (replyToken) {
        await replyMessageWithQuickReplies(replyToken, detailPrompt, []);
      }

      return true;
    }

    answers[question.id] = {
      question: question.text,
      answer: text,
      detail: null,
    };
  }

  const answeredQuestions = Object.keys(answers).length;

  const triage = evaluateFollowup(procedureType, answers);

  // RED: stop questionnaire immediately.
  if (triage.level === "RED") {
    await finishFollowup({
      ref,
      replyToken,
      lineUserId,
      patient: data.patient,
      procedure,
      answers,
      answeredQuestions,
      triage,
    });

    return true;
  }

  // Continue to next question.
  const nextIndex = index + 1;

  if (nextIndex < procedure.questions.length) {
    await ref.update({
      answers,
      answeredQuestions,
      awaitingDetail: false,
      pendingAnswer: null,
      currentQuestionIndex: nextIndex,
      updatedAt: FieldValue.serverTimestamp(),
    });

    await askQuestion(replyToken, lineUserId, ref.id, procedureType, nextIndex);

    return true;
  }

  // Completed all questions.
  await finishFollowup({
    ref,
    replyToken,
    lineUserId,
    patient: data.patient,
    procedure,
    answers,
    answeredQuestions,
    triage,
  });

  return true;
}

export async function expirePatientFollowups() {
  const db = getDb();

  const snapshot = await db
    .collection(COLLECTION)
    .where("status", "==", "in_progress")
    .get();

  const now = Date.now();

  let expiredCount = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    const expiresAt = data.expiresAt?.toMillis?.() || 0;

    if (!expiresAt || expiresAt > now) continue;

    // Close the incomplete questionnaire.
    await doc.ref.update({
      status: "incomplete",
      urgency: null,

      incompleteReason: "timeout",

      triage: {
        level: "NO_RESPONSE",
        escalationRequired: true,
        escalationTarget: ["nurse_coordinator"],
        reasons: ["ผู้ป่วยไม่ตอบแบบสอบถามภายใน 1 ชั่วโมง"],
      },

      restartPromptSent: false,

      completedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    expiredCount++;

    // Notify patient to restart.
    try {
      await pushMessage(
        data.lineUserId,
        "แบบสอบถามติดตามอาการครั้งก่อนหมดเวลาแล้วค่ะ " +
          "ระบบได้ปิดแบบสอบถามเดิมเป็นสถานะตอบไม่ครบแล้ว\n\n" +
          "หากต้องการกรอกใหม่ กรุณาส่งข้อความ " +
          '"ติดตามหลังรักษา" หรือกดปุ่มบน Rich Menu อีกครั้งค่ะ',
      );
    } catch (error) {
      console.error(
        "Follow-up timeout patient notification failed:",
        doc.id,
        error,
      );
    }

    // Notify staff.
    try {
      const adminGroupId = process.env.LINE_ADMIN_GROUP_ID;

      if (adminGroupId) {
        await pushMessage(
          adminGroupId,
          [
            "⚠️ PATIENT FOLLOW-UP: NO RESPONSE",
            "",
            `Follow-up ID: ${doc.id}`,
            `LINE ID: ${data.lineUserId}`,
            `Patient: ${data.patient?.firstName || ""} ${data.patient?.lastName || ""}`,
            `Procedure: ${data.procedureLabel || "ยังไม่เลือก"}`,
            "",
            "Patient did not complete the questionnaire within 1 hour.",
            "Please arrange patient follow-up.",
          ].join("\n"),
        );
      }
    } catch (error) {
      console.error("Follow-up timeout staff notification failed:", error);
    }
  }

  console.log(`Expired patient follow-ups: ${expiredCount}`);

  return expiredCount;
}
