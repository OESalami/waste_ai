import {
  getConversation,
  setConversation,
  deleteConversation,
} from "../memory/conversation.store.js";

// Shape of a fresh conversation. `data` is intentionally intent-agnostic;
// the AI service decides which fields matter for the current intent.
function createEmptyConversation(phoneNumber) {
  const now = new Date().toISOString();
  return {
    phoneNumber,
    intent: null,
    status: "new",
    data: {},
    pendingImage: null,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function getOrCreateConversation(phoneNumber) {
  const existing = getConversation(phoneNumber);
  if (existing) return existing;
  const fresh = createEmptyConversation(phoneNumber);
  setConversation(phoneNumber, fresh);
  return fresh;
}

function mergeConversationData(existingData, updatesData) {
  if (!updatesData) return { ...existingData };
  const merged = { ...existingData };
  for (const [key, value] of Object.entries(updatesData)) {
    if (
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.trim() === "")
    ) {
      continue;
    }
    merged[key] = value;
  }
  return merged;
}

export function updateConversation(phoneNumber, updates) {
  const conversation = getOrCreateConversation(phoneNumber);
  const updated = {
    ...conversation,
    ...updates,
    data: mergeConversationData(conversation.data, updates.data),
    updatedAt: new Date().toISOString(),
  };
  setConversation(phoneNumber, updated);
  return updated;
}

export function addMessage(phoneNumber, message) {
  const conversation = getOrCreateConversation(phoneNumber);
  conversation.messages.push(message);
  conversation.updatedAt = new Date().toISOString();
  setConversation(phoneNumber, conversation);
  return conversation;
}

export function clearConversation(phoneNumber) {
  deleteConversation(phoneNumber);
}

export function getConversationForDebug(phoneNumber) {
  return getConversation(phoneNumber);
}
