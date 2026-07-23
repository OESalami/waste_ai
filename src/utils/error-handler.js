// Centralized, lightweight error helpers used across the app.
// Keeps logging consistent and gives the controller layer friendly
// fallback copy to send back to residents over WhatsApp.

export class AppError extends Error {
  constructor(message, { cause, code } = {}) {
    super(message);
    this.name = "AppError";
    this.code = code || "APP_ERROR";
    if (cause) this.cause = cause;
  }
}

export function logError(scope, error) {
  const detail = error?.response?.data
    ? JSON.stringify(error.response.data)
    : error?.message || error;
  console.error(`[${scope}]`, detail);
}

export function logInfo(scope, message) {
  console.info(
    `[${scope}]`,
    typeof message === "string" ? message : JSON.stringify(message),
  );
}

export const FALLBACK_MESSAGES = {
  AI_FAILURE:
    "Sorry, I'm having trouble processing your request right now. Please try again in a moment.",
  IMAGE_FAILURE:
    "I couldn't analyze that image properly. Please try sending the photo again.",
  UNSUPPORTED_MESSAGE:
    "Sorry, I can only understand text messages and photos at the moment.",
  GENERIC: "Something went wrong on our end. Please try again in a moment.",
};
