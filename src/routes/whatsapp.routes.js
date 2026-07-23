import { Router } from "express";
import {
  verifyWebhook,
  handleIncomingMessage,
  getConversationDebug,
} from "../controllers/whatsapp.controller.js";
import { getAllPickupRequests } from "../memory/pickup.store.js";
import { getAllIncidents } from "../memory/incident.store.js";

const router = Router();

// Meta webhook verification + incoming messages
router.get("/api/whatsapp/webhook", verifyWebhook);
router.post("/api/whatsapp/webhook", handleIncomingMessage);

// Development/debug endpoints (not for production use)
router.get("/api/pickups", (req, res) => {
  res.json(getAllPickupRequests());
});

router.get("/api/incidents", (req, res) => {
  res.json(getAllIncidents());
});

router.get("/api/conversations/:phoneNumber", getConversationDebug);

export default router;
