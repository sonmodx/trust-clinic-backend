import express from "express";
import { expirePatientFollowups } from "../services/patientFollowup.js";

const router = express.Router();

router.post("/expire", async (req, res) => {
  const authorization = req.headers.authorization || "";

  if (
    !process.env.FOLLOWUP_CRON_SECRET ||
    authorization !== `Bearer ${process.env.FOLLOWUP_CRON_SECRET}`
  ) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized",
    });
  }

  try {
    const expiredCount = await expirePatientFollowups();

    return res.json({
      success: true,
      expiredCount,
    });
  } catch (error) {
    console.error("Follow-up expiration error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to expire follow-ups",
    });
  }
});

export default router;
