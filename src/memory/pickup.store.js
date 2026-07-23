// In-memory storage for completed pickup requests.

const pickupRequests = [];

export function savePickupRequest(request) {
  pickupRequests.push(request);
  return request;
}

export function getAllPickupRequests() {
  return pickupRequests;
}

export function getPickupRequestById(id) {
  return pickupRequests.find((request) => request.id === id) || null;
}
