// Simple in-memory counters for generating human-friendly reference numbers.
// These reset when the process restarts, which is acceptable for this MVP.

let pickupCounter = 0;
let incidentCounter = 0;

function pad(number, size = 4) {
  return String(number).padStart(size, "0");
}

export function generatePickupReference() {
  pickupCounter += 1;
  return `PK-${pad(pickupCounter)}`;
}

export function generateIncidentReference() {
  incidentCounter += 1;
  return `INC-${pad(incidentCounter)}`;
}
