import { FieldValue } from "firebase-admin/firestore";
import { getDb } from "../config/firebase.js";

export const DEFAULT_DISEASE_GROUP = "other_vascular_disease";

export const DISEASE_GROUPS = {
  varicose_veins: "เส้นเลือดขอด",
  dialysis: "ฟอกไต",
  other_vascular_disease: "โรคหลอดเลือดอื่นๆ",
};

// Create patient document when user adds LINE OA
export async function registerPatientIfMissing(lineUserId) {
  if (!lineUserId) throw new Error("lineUserId is required");

  const db = getDb();
  const patientRef = db.collection("patientInfo").doc(lineUserId);

  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(patientRef);

    // Already registered: do not create again
    if (snapshot.exists) {
      const existingData = snapshot.data();

      // Set default for existing patients
      if (!existingData.diseaseGroup) {
        transaction.update(patientRef, {
          diseaseGroup: DEFAULT_DISEASE_GROUP,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return {
        patientId: snapshot.id,
        isNew: false,
        data: {
          ...existingData,
          diseaseGroup: existingData.diseaseGroup || DEFAULT_DISEASE_GROUP,
        },
      };
    }

    const patientData = {
      patientId: lineUserId,
      lineUserId,

      firstName: null,
      lastName: null,

      diseaseGroup: DEFAULT_DISEASE_GROUP,

      symptoms: [],
      symptomCategory: null,
      urgency: null,

      registrationStatus: "pending",

      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    transaction.create(patientRef, patientData);

    return {
      patientId: lineUserId,
      isNew: true,
      data: patientData,
    };
  });
}

// Get patient information
export async function getPatientInfo(lineUserId) {
  const db = getDb();

  const snapshot = await db.collection("patientInfo").doc(lineUserId).get();

  if (!snapshot.exists) return null;

  return {
    patientId: snapshot.id,
    ...snapshot.data(),
  };
}

// Save patient's first name and last name
export async function savePatientName({ lineUserId, firstName, lastName }) {
  if (!lineUserId || !firstName || !lastName) {
    throw new Error("Patient name information is incomplete");
  }

  const db = getDb();
  const patientRef = db.collection("patientInfo").doc(lineUserId);

  await patientRef.set(
    {
      patientId: lineUserId,
      lineUserId,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      registrationStatus: "completed",
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  return {
    patientId: lineUserId,
    firstName,
    lastName,
  };
}

// Update patient's latest symptoms from AI Triage
export async function updatePatientSymptoms({ lineUserId, triage }) {
  const db = getDb();
  const patientRef = db.collection("patientInfo").doc(lineUserId);

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(patientRef);

    const patientData = {
      patientId: lineUserId,
      lineUserId,

      symptoms: triage.symptoms || [],
      symptomCategory: triage.category || null,
      urgency: triage.urgency || null,

      updatedAt: FieldValue.serverTimestamp(),
    };

    if (!snapshot.exists) {
      patientData.firstName = null;
      patientData.lastName = null;

      patientData.diseaseGroup = DEFAULT_DISEASE_GROUP;
      patientData.registrationStatus = "pending";
      patientData.createdAt = FieldValue.serverTimestamp();
    }

    transaction.set(patientRef, patientData, {
      merge: true,
    });
  });
}

export async function updatePatientDiseaseGroup({ lineUserId, diseaseGroup }) {
  if (!lineUserId) {
    throw new Error("lineUserId is required");
  }

  if (!Object.hasOwn(DISEASE_GROUPS, diseaseGroup)) {
    throw new Error("Invalid diseaseGroup");
  }

  const db = getDb();
  const patientRef = db.collection("patientInfo").doc(lineUserId);

  await patientRef.set(
    {
      patientId: lineUserId,
      lineUserId,
      diseaseGroup,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true },
  );

  return {
    patientId: lineUserId,
    diseaseGroup,
    diseaseGroupLabel: DISEASE_GROUPS[diseaseGroup],
  };
}
