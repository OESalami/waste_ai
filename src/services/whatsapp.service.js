import axios from "axios";
import { AppError, logError, logInfo } from "../utils/error-handler.js";

const API_VERSION = process.env.WHATSAPP_API_VERSION || "v21.0";

function getBaseUrl() {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!phoneNumberId) {
    throw new AppError("WHATSAPP_PHONE_NUMBER_ID is not set", {
      code: "MISSING_ENV",
    });
  }
  return `https://graph.facebook.com/${API_VERSION}/${phoneNumberId}`;
}

function getAuthHeaders() {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  if (!token) {
    throw new AppError("WHATSAPP_ACCESS_TOKEN is not set", {
      code: "MISSING_ENV",
    });
  }
  return { Authorization: `Bearer ${token}` };
}

/**
 * Sends a plain text WhatsApp message to a resident.
 */
export async function sendTextMessage(phoneNumber, message) {
  try {
    logInfo("whatsapp.service.sendTextMessage", {
      phoneNumber,
      message: message.length > 120 ? `${message.slice(0, 117)}...` : message,
    });
    await axios.post(
      `${getBaseUrl()}/messages`,
      {
        messaging_product: "whatsapp",
        to: phoneNumber,
        type: "text",
        text: { body: message },
      },
      { headers: getAuthHeaders() },
    );
  } catch (error) {
    logError("whatsapp.service.sendTextMessage", error);
    throw new AppError("Failed to send WhatsApp message", {
      cause: error,
      code: "WHATSAPP_SEND_ERROR",
    });
  }
}

export async function markMessageRead(messageId) {
  try {
    await axios.post(
      `${getBaseUrl()}/messages`,
      {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
      },
      { headers: getAuthHeaders() },
    );
  } catch (error) {
    logError("whatsapp.service.markMessageRead", error);
  }
}

export async function sendTypingIndicator(
  _phoneNumber,
  messageId,
  action = "typing_on",
) {
  try {
    const type = action === "typing_off" ? "none" : "text";
    await axios.post(
      `${getBaseUrl()}/messages`,
      {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        typing_indicator: {
          type,
        },
      },
      { headers: getAuthHeaders() },
    );
  } catch (error) {
    logError("whatsapp.service.sendTypingIndicator", error);
  }
}

/**
 * Resolves a WhatsApp media ID into a temporary, authenticated download URL.
 */
export async function getMediaUrl(mediaId) {
  try {
    const response = await axios.get(
      `https://graph.facebook.com/${API_VERSION}/${mediaId}`,
      {
        headers: getAuthHeaders(),
      },
    );
    return {
      url: response.data.url,
      mimeType: response.data.mime_type,
    };
  } catch (error) {
    logError("whatsapp.service.getMediaUrl", error);
    throw new AppError("Failed to resolve WhatsApp media URL", {
      cause: error,
      code: "WHATSAPP_MEDIA_ERROR",
    });
  }
}

/**
 * Downloads media bytes from a resolved WhatsApp media URL and returns base64.
 */
export async function downloadMedia(mediaUrl) {
  try {
    const response = await axios.get(mediaUrl, {
      headers: getAuthHeaders(),
      responseType: "arraybuffer",
    });
    return Buffer.from(response.data).toString("base64");
  } catch (error) {
    logError("whatsapp.service.downloadMedia", error);
    throw new AppError("Failed to download WhatsApp media", {
      cause: error,
      code: "WHATSAPP_DOWNLOAD_ERROR",
    });
  }
}

/**
 * Convenience helper combining resolution + download for an incoming media ID.
 */
export async function fetchMediaAsBase64(mediaId) {
  const { url, mimeType } = await getMediaUrl(mediaId);
  const base64 = await downloadMedia(url);
  return { base64, mimeType };
}
