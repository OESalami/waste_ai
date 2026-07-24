import { GoogleGenerativeAI, SchemaType } from "@google/generative-ai";
import {
  buildSystemPrompt,
  buildTurnPrompt,
  buildImageAnalysisPrompt,
} from "../prompts/waste-agent.prompt.js";
import { AppError, logError, logInfo } from "../utils/error-handler.js";

// Gemma 4 has been observed to ignore `responseMimeType: "application/json"`
// on its own — Gemini respects the mime type alone, but Gemma reportedly
// needs a full responseSchema to reliably enforce structured JSON output.
// We provide both. "data" is intentionally loose (no fixed `required` list)
// since its shape differs between REQUEST_PICKUP and REPORT_INCIDENT.
const TURN_RESPONSE_SCHEMA = {
  type: SchemaType.OBJECT,
  properties: {
    intent: { type: SchemaType.STRING },
    status: { type: SchemaType.STRING },
    data: {
      type: SchemaType.OBJECT,
      properties: {
        wasteType: { type: SchemaType.STRING, nullable: true },
        quantity: { type: SchemaType.STRING, nullable: true },
        location: { type: SchemaType.STRING, nullable: true },
        contactNumber: { type: SchemaType.STRING, nullable: true },
        pickupTime: { type: SchemaType.STRING, nullable: true },
        imageReceived: { type: SchemaType.BOOLEAN, nullable: true },
        description: { type: SchemaType.STRING, nullable: true },
        imageAnalysis: {
          type: SchemaType.OBJECT,
          nullable: true,
          properties: {
            wasteType: { type: SchemaType.STRING, nullable: true },
            estimatedSize: { type: SchemaType.STRING, nullable: true },
            severity: { type: SchemaType.STRING, nullable: true },
            floodRisk: { type: SchemaType.STRING, nullable: true },
            healthRisk: { type: SchemaType.STRING, nullable: true },
            blockedDrain: { type: SchemaType.STRING, nullable: true },
            summary: { type: SchemaType.STRING, nullable: true },
          },
        },
        authorityDecision: {
          type: SchemaType.OBJECT,
          nullable: true,
          properties: {
            action: { type: SchemaType.STRING, nullable: true },
            authority: { type: SchemaType.STRING, nullable: true },
            reasoning: { type: SchemaType.STRING, nullable: true },
          },
        },
      },
    },
    missingFields: {
      type: SchemaType.ARRAY,
      items: { type: SchemaType.STRING },
    },
    nextQuestion: { type: SchemaType.STRING, nullable: true },
    userResponse: { type: SchemaType.STRING },
  },
  required: [
    "intent",
    "status",
    "data",
    "missingFields",
    "nextQuestion",
    "userResponse",
  ],
};

const IMAGE_ANALYSIS_SCHEMA = {
  type: SchemaType.OBJECT,
  properties: {
    wasteType: { type: SchemaType.STRING },
    estimatedSize: { type: SchemaType.STRING },
    severity: { type: SchemaType.STRING },
    floodRisk: { type: SchemaType.STRING },
    healthRisk: { type: SchemaType.STRING },
    blockedDrain: { type: SchemaType.STRING },
    summary: { type: SchemaType.STRING },
  },
  required: [
    "wasteType",
    "estimatedSize",
    "severity",
    "floodRisk",
    "healthRisk",
    "blockedDrain",
    "summary",
  ],
};

let genAI;
function getClient() {
  if (!genAI) {
    if (!process.env.GEMINI_API_KEY) {
      throw new AppError("GEMINI_API_KEY is not set", { code: "MISSING_ENV" });
    }
    genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  }
  return genAI;
}

function getModel(systemInstruction, responseSchema) {
  const client = getClient();
  const modelName =
    process.env.GEMINI_MODEL || process.env.GEMMA_MODEL || "gemini-2.0-flash";
  return client.getGenerativeModel({
    model: modelName,
    systemInstruction,
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema,
      temperature: 0.4,
    },
  });
}

async function generateContentWithRetry(model, prompt, maxAttempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await model.generateContent(prompt);
    } catch (error) {
      lastError = error;
      const isTransient =
        error?.message?.includes("fetch failed") ||
        error?.message?.includes("timeout") ||
        error?.status === 429 ||
        error?.status === 500 ||
        error?.status === 503;

      if (!isTransient || attempt >= maxAttempts) {
        throw error;
      }

      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }

  throw lastError;
}

// Strips accidental markdown code fences, just in case the model
// doesn't fully respect responseMimeType.
function safeParseJson(rawText) {
  const cleaned = rawText
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (error) {
    const parseError = new AppError("Failed to parse AI JSON response", {
      cause: error,
      code: "AI_PARSE_ERROR",
    });
    parseError.rawText = cleaned;
    throw parseError;
  }
}

function normalizeAgentResponse(parsed) {
  if (typeof parsed.data === "string") {
    const trimmed = parsed.data.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        parsed.data = JSON.parse(trimmed);
      } catch (error) {
        logInfo("ai.service.normalizeAgentResponse", {
          warning: "Failed to parse stringified data field from AI response",
          rawData: trimmed,
          error: error.message,
        });
      }
    }
  }

  if (!parsed.data || typeof parsed.data !== "object") {
    parsed.data = {};
  }

  if (!Array.isArray(parsed.missingFields)) {
    parsed.missingFields = [];
  } else {
    parsed.missingFields = parsed.missingFields.filter(
      (field) => typeof field === "string" && field.trim() !== "",
    );
  }

  return parsed;
}

export function inferIncidentDescription({
  message,
  imageAnalysis,
  existingDescription,
}) {
  if (existingDescription && existingDescription.trim()) {
    return existingDescription.trim();
  }

  const parts = [];
  if (imageAnalysis?.summary) {
    parts.push(imageAnalysis.summary);
  }
  if (message && message.trim()) {
    parts.push(message.trim());
  }

  const reasons = [];
  if (String(imageAnalysis?.blockedDrain || "").toLowerCase() === "true") {
    reasons.push("The waste is blocking a drain.");
  }

  const floodRisk = String(imageAnalysis?.floodRisk || "").toLowerCase();
  if (floodRisk === "high") {
    reasons.push("This creates a high flood risk.");
  } else if (floodRisk === "medium") {
    reasons.push("This creates a moderate flood risk.");
  } else if (floodRisk === "low") {
    reasons.push("This creates a low flood risk.");
  }

  const severity = String(imageAnalysis?.severity || "").toLowerCase();
  if (severity === "high") {
    reasons.push("The situation looks severe.");
  } else if (severity === "medium") {
    reasons.push("The situation looks moderately severe.");
  }

  if (reasons.length > 0) {
    parts.push(reasons.join(" "));
  }

  const description = parts.join(" ").trim();
  return description || "Illegal dumping or waste accumulation was reported.";
}

export function inferAuthorityDecision({ message, imageAnalysis }) {
  const text = `${message || ""} ${imageAnalysis?.summary || ""}`.toLowerCase();
  const blockedDrain = String(imageAnalysis?.blockedDrain || "").toLowerCase();
  const floodRisk = String(imageAnalysis?.floodRisk || "").toLowerCase();
  const severity = String(imageAnalysis?.severity || "").toLowerCase();
  const healthRisk = String(imageAnalysis?.healthRisk || "").toLowerCase();

  const mentionsDanger = /danger|risk|injury|criminal|attack|road|blocking|flood|drain|overflow|hazard/i.test(text);

  if (blockedDrain === "true" && (floodRisk === "high" || mentionsDanger)) {
    return {
      action: "ESCALATE",
      authority: "NADMO",
      reasoning: "The report points to a blocked drain and a flood risk that needs urgent attention.",
    };
  }

  if (severity === "high" || healthRisk === "high" || /illegal dumping|dumped|waste|overflow|bin/i.test(text)) {
    return {
      action: "ESCALATE",
      authority: "AMA",
      reasoning: "The issue appears to be a sanitation problem that should be handled by the city authority.",
    };
  }

  return {
    action: "RECORD_ONLY",
    authority: "NONE",
    reasoning: "The issue looks minor and can be recorded for follow-up without immediate escalation.",
  };
}

export function applyIncidentContextFallback(
  parsed,
  { message, conversation, imageAnalysis },
) {
  if (!parsed || parsed.intent !== "REPORT_INCIDENT") {
    return parsed;
  }

  const data =
    parsed.data && typeof parsed.data === "object" ? parsed.data : {};
  parsed.data = data;
  const conversationData = conversation?.data || {};

  if (!data.imageReceived && imageAnalysis) {
    data.imageReceived = true;
  }
  if (!data.location && conversationData.location) {
    data.location = conversationData.location;
  }
  if (!data.imageAnalysis && imageAnalysis) {
    data.imageAnalysis = imageAnalysis;
  }

  if (!data.description || String(data.description).trim() === "") {
    data.description = inferIncidentDescription({
      message,
      imageAnalysis,
      existingDescription: data.description,
    });
  }

  if (!data.authorityDecision) {
    data.authorityDecision = inferAuthorityDecision({
      message,
      imageAnalysis: data.imageAnalysis || imageAnalysis,
    });
  }

  const remainingMissing = [];
  if (!data.location || String(data.location).trim() === "") {
    remainingMissing.push("location");
  }
  if (!data.description || String(data.description).trim() === "") {
    remainingMissing.push("description");
  }

  parsed.missingFields = remainingMissing;

  if (data.location && data.description) {
    parsed.status = "completed";
    parsed.nextQuestion = null;
    parsed.userResponse =
      "Thanks, I’ve captured the incident details and I’ll make sure it is routed to the right authority for follow-up.";
  }

  return parsed;
}

/**
 * Processes an incoming text message against the current conversation state.
 * Returns the structured agent response (intent, status, data, nextQuestion, userResponse).
 */
export async function processTextMessage({
  message,
  conversation,
  imageAnalysis = null,
}) {
  try {
    logInfo("ai.service.processTextMessage", {
      incomingMessage: message,
      conversationIntent: conversation.intent,
      conversationStatus: conversation.status,
    });

    const model = getModel(buildSystemPrompt(), TURN_RESPONSE_SCHEMA);
    const prompt = buildTurnPrompt({
      conversation,
      incomingMessage: message,
      imageAnalysis,
    });

    const result = await generateContentWithRetry(model, prompt);
    const rawText = result.response.text();
    const parsed = normalizeAgentResponse(safeParseJson(rawText));
    applyIncidentContextFallback(parsed, {
      message,
      conversation,
      imageAnalysis,
    });
    validateAgentResponse(parsed);

    logInfo("ai.service.processTextMessage", {
      intent: parsed.intent,
      status: parsed.status,
      userResponse: parsed.userResponse,
      missingFields: parsed.missingFields,
    });

    return parsed;
  } catch (error) {
    if (error.code === "AI_PARSE_ERROR" && error.rawText) {
      logError("ai.service.processTextMessage", {
        message: error.message,
        rawText: error.rawText,
      });
    } else {
      logError("ai.service.processTextMessage", error);
    }
    throw error instanceof AppError
      ? error
      : new AppError("Gemma request failed", {
          cause: error,
          code: "AI_REQUEST_ERROR",
        });
  }
}

/**
 * Analyzes an incident photo and returns a structured analysis object.
 * Does not touch conversation flow directly — the caller decides how to
 * fold the analysis into the conversation and the next AI turn.
 */
export async function analyzeIncidentImage({ base64Data, mimeType }) {
  try {
    const model = getModel(buildImageAnalysisPrompt(), IMAGE_ANALYSIS_SCHEMA);
    const result = await generateContentWithRetry(model, [
      {
        inlineData: {
          data: base64Data,
          mimeType,
        },
      },
      { text: "Analyze this waste incident photo as instructed." },
    ]);
    const rawText = result.response.text();
    const parsed = safeParseJson(rawText);

    logInfo("ai.service.analyzeIncidentImage", {
      wasteType: parsed.wasteType,
      severity: parsed.severity,
      floodRisk: parsed.floodRisk,
      blockedDrain: parsed.blockedDrain,
    });

    return parsed;
  } catch (error) {
    logError("ai.service.analyzeIncidentImage", error);
    throw error instanceof AppError
      ? error
      : new AppError("Gemma image analysis failed", {
          cause: error,
          code: "AI_IMAGE_ERROR",
        });
  }
}

/**
 * Convenience wrapper used by the controller for the image-report flow:
 * runs image analysis, then immediately runs a text turn so the AI can
 * fold the analysis into conversation state and produce the next question.
 */
export async function processImageMessage({ message, conversation, image }) {
  const imageAnalysis = await analyzeIncidentImage({
    base64Data: image.base64,
    mimeType: image.mimeType,
  });

  const agentResponse = await processTextMessage({
    message: message || "(resident sent a photo of the incident)",
    conversation,
    imageAnalysis,
  });

  return { agentResponse, imageAnalysis };
}

function validateAgentResponse(parsed) {
  const requiredKeys = [
    "intent",
    "status",
    "data",
    "missingFields",
    "nextQuestion",
    "userResponse",
  ];
  const missing = requiredKeys.filter((key) => !(key in parsed));
  if (missing.length > 0) {
    throw new AppError(
      `AI response missing required keys: ${missing.join(", ")}`,
      {
        code: "AI_SCHEMA_ERROR",
      },
    );
  }

  if (parsed.status === "completed") {
    if (
      Array.isArray(parsed.missingFields) &&
      parsed.missingFields.length > 0
    ) {
      logInfo("ai.service.validateAgentResponse", {
        warning:
          "AI marked response completed but still reported missingFields",
        missingFields: parsed.missingFields,
        parsedData: parsed.data,
      });
      parsed.status = "collecting_information";
    }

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

    const requiredFields = requiredFieldsByIntent[parsed.intent];
    if (Array.isArray(requiredFields)) {
      const missingRequired = requiredFields.filter(
        (field) =>
          parsed.data?.[field] === undefined ||
          parsed.data?.[field] === null ||
          parsed.data?.[field] === "",
      );
      if (missingRequired.length > 0) {
        logInfo("ai.service.validateAgentResponse", {
          warning: `${parsed.intent} was marked completed by AI but missing required fields`,
          missingFields: missingRequired,
          parsedData: parsed.data,
        });
        parsed.status = "collecting_information";
        parsed.missingFields = missingRequired;

        const firstMissing = missingRequired[0];
        parsed.nextQuestion = followUpQuestions[parsed.intent][firstMissing];
        parsed.userResponse = `I still need one more detail to complete your ${
          parsed.intent === "REQUEST_PICKUP"
            ? "pickup request"
            : "incident report"
        }: ${followUpQuestions[parsed.intent][firstMissing]}`;
      }
    }
  }
}
