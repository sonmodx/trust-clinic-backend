import express from "express";
import dotenv from "dotenv";
import multer from "multer";

import webhookRouter from "./routes/webhook.js";
import conversationRoutes from "./routes/conversations.js";
import handoverRoutes from "./routes/handovers.js";
import staffRoutes from "./routes/staff.js";
import authRoutes from "./routes/auth.js";
import followupRoutes from "./routes/followups.js";
import cors from "cors";
dotenv.config();

const app = express();

app.use(
  cors({
    origin: process.env.FRONTEND_WEBSITE_URL || "http://localhost:5173",
  }),
);
// Preserve raw body for LINE signature verification
app.use(
  express.json({
    verify: (req, res, buf) => {
      req.rawBody = Buffer.from(buf);
    },
  }),
);

app.get("/", (req, res) => {
  res.json({
    status: "running",
    app: process.env.APP_NAME,
  });
});

// LINE Webhook
app.use("/webhook", webhookRouter);
// API Routes
app.use("/api/conversations", conversationRoutes);

app.use("/api/handovers", handoverRoutes);

app.use("/api/staff", staffRoutes);

app.use("/api/auth", authRoutes);

app.use("/api/followups", followupRoutes);

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      message:
        err.code === "LIMIT_FILE_SIZE"
          ? "File size exceeds the allowed limit"
          : err.message,
    });
  }

  if (err) {
    return res.status(400).json({
      success: false,
      message: err.message || "Request failed",
    });
  }

  next();
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
