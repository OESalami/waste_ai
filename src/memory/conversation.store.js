// In-memory conversation state, keyed by WhatsApp phone number.
// This intentionally lives only for the lifetime of the Node process.
// See README for how this would migrate to a real database later.

const conversations = new Map();

export function getConversation(phoneNumber) {
  return conversations.get(phoneNumber) || null;
}

export function setConversation(phoneNumber, conversation) {
  conversations.set(phoneNumber, conversation);
  return conversation;
}

export function deleteConversation(phoneNumber) {
  conversations.delete(phoneNumber);
}

export function getAllConversations() {
  return Array.from(conversations.values());
}
