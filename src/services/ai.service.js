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
  return client.getGenerativeModel({
    model: process.env.GEMMA_MODEL || "gemma-4-12b-it",
    systemInstruction,
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema,
      temperature: 0.4,
    },
  });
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

    const result = await model.generateContent(prompt);
    const rawText = result.response.text();
    const parsed = safeParseJson(rawText);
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
    const result = await model.generateContent([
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

  if (parsed.status === "completed" && parsed.intent === "REQUEST_PICKUP") {
    const pickupFields = [
      "wasteType",
      "quantity",
      "location",
      "contactNumber",
      "pickupTime",
    ];
    const missingPickupFields = pickupFields.filter(
      (field) =>
        parsed.data?.[field] === undefined ||
        parsed.data?.[field] === null ||
        parsed.data?.[field] === "",
    );
    if (missingPickupFields.length > 0) {
      logInfo("ai.service.validateAgentResponse", {
        warning:
          "REQUEST_PICKUP was marked completed by AI but missing required fields",
        missingFields: missingPickupFields,
        parsedData: parsed.data,
      });
    }
  }
}
