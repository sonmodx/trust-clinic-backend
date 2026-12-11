import express from "express";

import {
  getHandovers,
  claimHandover,
  updateHandoverStatus,
} from "../services/handover.js";

const router = express.Router();

// TODO: ใส่ Authentication Middleware ก่อนใช้งานจริง

router.get("/", async (req, res) => {
  try {
    const handovers = await getHandovers({
      status: req.query.status,
      limit: req.query.limit,
    });

    res.json({
      success: true,
      handovers,
    });
  } catch (error) {
    console.error("Get handovers error:", error);

    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
});

router.post("/:id/claim", async (req, res) => {
  try {
    // เปลี่ยนเป็น req.user.uid เมื่อเชื่อม Authentication
    const staffId = req.user?.uid;

    if (!staffId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const result = await claimHandover(req.params.id, staffId);

    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error("Claim handover error:", error);

    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
});

router.patch("/:id/status", async (req, res) => {
  try {
    const staffId = req.user?.uid;

    if (!staffId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required",
      });
    }

    const result = await updateHandoverStatus({
      handoverId: req.params.id,
      status: req.body.status,
      staffId,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error("Update handover error:", error);

    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
});

export default router;
