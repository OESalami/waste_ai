import {
  getOrCreateConversation,
  updateConversation,
  addMessage,
  clearConversation,
} from "../services/conversation.service.js";
import {
  processTextMessage,
  processImageMessage,
} from "../services/ai.service.js";
import {
  sendTextMessage,
  fetchMediaAsBase64,
  markMessageRead,
  sendTypingIndicator,
} from "../services/whatsapp.service.js";
import {
  generatePickupReference,
  generateIncidentReference,
} from "../utils/reference-generator.js";
import { savePickupRequest } from "../memory/pickup.store.js";
import { saveIncident } from "../memory/incident.store.js";
import {
  logError,
  logInfo,
  FALLBACK_MESSAGES,
} from "../utils/error-handler.js";

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN;

// --- Webhook verification (GET /webhook) ---

export function verifyWebhook(req, res) {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
}

// --- Incoming message handling (POST /webhook) ---

export async function handleIncomingMessage(req, res) {
  // Always ack immediately so WhatsApp doesn't retry/timeout on us;
  // the actual work happens after we respond.
  res.sendStatus(200);

  try {
    const entry = req.body?.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;
    const message = value?.messages?.[0];

    if (!message) return; // status update / non-message webhook, ignore

    const messageId = message.id;
    if (messageId) {
      markMessageRead(messageId).catch((error) =>
        logError("whatsapp.controller.markMessageRead", error),
      );
    }

    const phoneNumber = message.from;
    const incomingSummary =
      message.type === "text"
        ? message.text.body
        : message.type === "image"
          ? `[image] ${message.image?.caption || "no caption"}`
          : `[${message.type}]`;

    logInfo("whatsapp.controller.handleIncomingMessage", {
      phoneNumber,
      incomingSummary,
    });

    if (message.type === "text") {
      await handleTextMessage(phoneNumber, message.text.body, messageId);
    } else if (message.type === "image") {
      await handleImageMessage(phoneNumber, message.image, messageId);
    } else {
      await sendTextMessage(phoneNumber, FALLBACK_MESSAGES.UNSUPPORTED_MESSAGE);
    }
  } catch (error) {
    logError("whatsapp.controller.handleIncomingMessage", error);
  }
}

async function handleTextMessage(phoneNumber, text, incomingMessageId) {
  const conversation = getOrCreateConversation(phoneNumber);
  addMessage(phoneNumber, { role: "user", content: text });

  let agentResponse;
  try {
    agentResponse = await processTextMessage({ message: text, conversation });
  } catch (error) {
    logError("whatsapp.controller.handleTextMessage", error);
    await sendTextMessage(phoneNumber, FALLBACK_MESSAGES.AI_FAILURE);
    return;
  }

  try {
    await applyAgentResponse(phoneNumber, agentResponse, incomingMessageId);
  } catch (error) {
    logError("whatsapp.controller.handleTextMessage.applyAgentResponse", error);
    await sendTextMessage(phoneNumber, FALLBACK_MESSAGES.GENERIC);
  }
}

async function handleImageMessage(
  phoneNumber,
  imagePayload,
  incomingMessageId,
) {
  const conversation = getOrCreateConversation(phoneNumber);
  addMessage(phoneNumber, { role: "user", content: "[sent a photo]" });

  let image;
  try {
    const { base64, mimeType } = await fetchMediaAsBase64(imagePayload.id);
    image = { base64, mimeType };
  } catch (error) {
    logError("whatsapp.controller.handleImageMessage.download", error);
    await sendTextMessage(phoneNumber, FALLBACK_MESSAGES.IMAGE_FAILURE);
    return;
  }

  // Only image analysis makes sense once we know (or can infer) the
  // resident is in the incident-reporting flow. If intent isn't yet set,
  // we still analyze — an unsolicited photo is a strong incident signal —
  // and let the AI classify it via the caption text.
  let result;
  try {
    result = await processImageMessage({
      message: imagePayload.caption || "",
      conversation,
      image,
    });
  } catch (error) {
    logError("whatsapp.controller.handleImageMessage.analysis", error);
    await sendTextMessage(phoneNumber, FALLBACK_MESSAGES.IMAGE_FAILURE);
    return;
  }

  // Stash the raw image on the conversation so it can be persisted with
  // the completed incident record.
  updateConversation(phoneNumber, { pendingImage: image });

  try {
    await applyAgentResponse(
      phoneNumber,
      result.agentResponse,
      incomingMessageId,
    );
  } catch (error) {
    logError(
      "whatsapp.controller.handleImageMessage.applyAgentResponse",
      error,
    );
    await sendTextMessage(phoneNumber, FALLBACK_MESSAGES.GENERIC);
  }
}

/**
 * Shared logic: takes the AI's structured turn response, updates
 * conversation state, sends the reply, and finalizes the workflow
 * (saving the record + clearing conversation) if the AI marked it complete.
 */
async function applyAgentResponse(
  phoneNumber,
  agentResponse,
  incomingMessageId = null,
) {
  const { intent, status, data, userResponse } = agentResponse;

  const conversation = updateConversation(phoneNumber, {
    intent: intent === "UNKNOWN" ? null : intent,
    status: status === "completed" ? "completed" : "collecting_information",
    data,
  });

  const requiredFieldsByIntent = {
    REQUEST_PICKUP: [
      "wasteType",
      "quantity",
      "location",
      "contactNumber",
      "pickupTime",
    ],
    REPORT_INCIDENT: ["location", "description"],
  };

  const followUpQuestions = {
    REQUEST_PICKUP: {
      wasteType: "What type of waste should be picked up?",
      quantity:
        "How much waste do you have? (e.g., bags, buckets, or containers?)",
      location:
        "Where is the waste located? Please give an address or a nearby landmark.",
      contactNumber:
        "What is the best phone number for the collector to call when they are nearby?",
      pickupTime:
        "When would you like the waste to be picked up? (ASAP, or a specific date/time/schedule)",
    },
    REPORT_INCIDENT: {
      location:
        "Where is the incident located? Please give an address or a nearby landmark.",
      description:
        "Please describe the problem in a short sentence so I can complete the report.",
    },
  };

  if (status === "completed" && requiredFieldsByIntent[intent]) {
    const missingRequired = requiredFieldsByIntent[intent].filter(
      (field) => !conversation.data?.[field] || conversation.data?.[field] === "",
    );
    if (missingRequired.length > 0) {
      const firstMissing = missingRequired[0];
      const recoveryMessage =
        `I still need one more detail to complete your ${
          intent === "REQUEST_PICKUP" ? "pickup request" : "incident report"
        }: ${followUpQuestions[intent][firstMissing]}`;

      logInfo("whatsapp.controller.applyAgentResponse", {
        phoneNumber,
        warning:
          `${intent} was marked completed by AI but required fields were still missing.`,
        missingFields: missingRequired,
      });

      updateConversation(phoneNumber, { status: "collecting_information" });
      await sendTextMessage(phoneNumber, recoveryMessage);
      return;
    }
  }

  logInfo("whatsapp.controller.applyAgentResponse", {
    phoneNumber,
    intent,
    status,
    userResponse,
    missingFields: agentResponse.missingFields,
  });

  addMessage(phoneNumber, { role: "assistant", content: userResponse });
  if (incomingMessageId) {
    await sendTypingIndicator(
      phoneNumber,
      incomingMessageId,
      "typing_on",
    ).catch((error) =>
      logError("whatsapp.controller.sendTypingIndicator.on", error),
    );
  }

  await sendTextMessage(phoneNumber, userResponse);

  if (status === "completed" && intent === "REQUEST_PICKUP") {
    const requiredFields = [
      "wasteType",
      "quantity",
      "location",
      "contactNumber",
      "pickupTime",
    ];
    const missing = requiredFields.filter(
      (field) =>
        !conversation.data?.[field] || conversation.data?.[field] === "",
    );

    if (missing.length > 0) {
      const firstMissing = missing[0];
      const followUpQuestions = {
        wasteType: "What type of waste should be picked up?",
        quantity:
          "How much waste do you have? (e.g., bags, buckets, or containers?)",
        location:
          "Where is the waste located? Please give an address or a nearby landmark.",
        contactNumber:
          "What is the best phone number for the collector to call when they are nearby?",
        pickupTime:
          "When would you like the waste to be picked up? (ASAP, or a specific date/time/schedule)",
      };
      const recoveryMessage =
        "I still need one more detail to complete your pickup request: " +
        followUpQuestions[firstMissing];

      logInfo("whatsapp.controller.applyAgentResponse", {
        phoneNumber,
        warning:
          "REQUEST_PICKUP was marked completed by AI but required fields were still missing.",
        missingFields: missing,
      });

      updateConversation(phoneNumber, { status: "collecting_information" });
      await sendTextMessage(phoneNumber, recoveryMessage);
      return;
    }
  }

  if (status !== "completed") return;

  try {
    if (intent === "REQUEST_PICKUP") {
      const record = savePickupRequest({
        id: generatePickupReference(),
        phoneNumber,
        wasteType: data.wasteType,
        quantity: data.quantity,
        location: data.location,
        contactNumber: data.contactNumber,
        pickupTime: data.pickupTime,
        status: "pending",
        createdAt: new Date().toISOString(),
      });
      await sendConfirmation(phoneNumber, formatPickupConfirmation(record));
      clearConversation(phoneNumber);
    } else if (intent === "REPORT_INCIDENT") {
      const record = saveIncident({
        id: generateIncidentReference(),
        phoneNumber,
        image: conversation.pendingImage || null,
        location: data.location,
        description: data.description,
        analysis: data.imageAnalysis || null,
        authorityDecision: data.authorityDecision || null,
        status: "open",
        createdAt: new Date().toISOString(),
      });
      await sendConfirmation(phoneNumber, formatIncidentConfirmation(record));
      clearConversation(phoneNumber);
    }
  } catch (error) {
    logError("whatsapp.controller.applyAgentResponse.completeFlow", error);
    // The primary response has already been sent; do not send a second fallback.
  }
}

// A rough heuristic for whether the resident asked for immediate pickup vs.
// a scheduled time, used only to phrase the confirmation message. This is
// a simulated dispatch for the MVP — no real collector is contacted.
const IMMEDIATE_PATTERN =
  /\b(asap|now|immediately|right away|as soon as possible)\b/i;

function isImmediatePickup(pickupTime) {
  return typeof pickupTime === "string" && IMMEDIATE_PATTERN.test(pickupTime);
}

async function sendConfirmation(phoneNumber, message) {
  await sendTextMessage(phoneNumber, message);
}

function formatPickupConfirmation(record) {
  const arrivalLine = isImmediatePickup(record.pickupTime)
    ? "A collector will be there in a few minutes."
    : `Your pickup is scheduled for: ${record.pickupTime}.`;

  const safeText = (value) =>
    value === undefined || value === null || value === ""
      ? "(not provided)"
      : value;

  return [
    "Your waste pickup request has been received successfully.",
    "",
    `Reference: ${safeText(record.id)}`,
    "",
    `Waste: ${safeText(record.wasteType)}`,
    `Quantity: ${safeText(record.quantity)}`,
    `Location: ${safeText(record.location)}`,
    `Contact: ${safeText(record.contactNumber)}`,
    "",
    arrivalLine,
  ].join("\n");
}

// NOTE: This MVP simulates authority routing — Gemma 4 makes a real decision
// about which authority an incident should go to, but no real call/API
// integration is made. In production, this is where a call to AMA's,
// NADMO's, or the Police's actual reporting channel would be triggered.
const AUTHORITY_LABELS = {
  BUS_STOP_BOYS: "local waste collectors (Bus Stop Boys)",
  AMA: "the Accra Metropolitan Assembly (AMA)",
  NADMO: "NADMO (National Disaster Management Organisation)",
  POLICE: "the Police",
};

function formatIncidentConfirmation(record) {
  const severity = record.analysis?.severity || "unknown";
  const floodRisk = record.analysis?.floodRisk || "unknown";
  const decision = record.authorityDecision;

  const routingLine =
    decision?.action === "ESCALATE" && AUTHORITY_LABELS[decision.authority]
      ? `This has been flagged and routed to ${AUTHORITY_LABELS[decision.authority]}.`
      : "This has been recorded for follow-up.";

  return [
    "Thank you. Your incident report has been recorded successfully.",
    "",
    `Reference: ${record.id}`,
    "",
    `Issue: ${record.description}`,
    `Location: ${record.location}`,
    `Severity: ${severity}`,
    `Flood risk: ${floodRisk}`,
    "",
    routingLine,
  ].join("\n");
}

// --- Development/debug endpoints ---

export function getConversationDebug(req, res) {
  const conversation = getOrCreateConversation(req.params.phoneNumber);
  res.json(conversation);
}
