import "dotenv/config";
import express from "express";
import whatsappRoutes from "./routes/whatsapp.routes.js";

const REQUIRED_ENV_VARS = [
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "GEMINI_API_KEY",
];

function checkEnv() {
  const missing = REQUIRED_ENV_VARS.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    console.warn(
      `[startup] Warning: missing environment variables: ${missing.join(", ")}. ` +
        "The server will start, but related features will fail until these are set. See .env.example.",
    );
  }
}

const app = express();

app.use(express.json({ limit: "5mb" }));

app.get("/", (req, res) => {
  res.json({ status: "ok", service: "ai-waste-assistant" });
});

app.use("/", whatsappRoutes);

// Fallback error handler for anything that slips past controller-level try/catch.
app.use((err, req, res, next) => {
  console.error("[unhandled error]", err);
  res.status(500).json({ error: "Internal server error" });
});

checkEnv();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`AI Waste Assistant server running on port ${PORT}`);
});
