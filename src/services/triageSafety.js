export function applyTriageSafety(triage) {
  const result = structuredClone(triage);

  // Critical cases must always be escalated
  if (result.urgency === "critical") {
    result.category = "emergency";
    result.escalation = {
      required: true,
      reason:
        result.escalation?.reason ||
        "Potential emergency requiring immediate medical assessment",
      target: "medical_staff",
    };

    result.recommended_action = "emergency_instruction";

    result.patient_reply =
      "จากข้อมูลที่คุณแจ้ง อาจมีความเสี่ยงที่ต้องได้รับการช่วยเหลือ " +
      "กรุณาติดต่อบริการการแพทย์ฉุกเฉิน 1669 หรือไปยังห้องฉุกเฉินทันที " +
      "ไม่ควรรอการตอบกลับจากแชตนี้ค่ะ";
  }

  // High urgency must always be escalated
  if (result.urgency === "high") {
    result.escalation.required = true;

    result.escalation.target = result.escalation.target || "medical_staff";
  }

  // Low confidence must not be treated as reassuring
  if (result.confidence < 0.5) {
    result.escalation.required = true;

    result.escalation.reason =
      "AI confidence is low. Human assessment is required.";

    result.escalation.target = "medical_staff";

    if (result.urgency === "low") {
      result.urgency = "medium";
    }
  }

  // An escalation action cannot be sent without escalation
  if (
    result.recommended_action === "escalate" ||
    result.recommended_action === "emergency_instruction"
  ) {
    result.escalation.required = true;
  }

  return result;
}
