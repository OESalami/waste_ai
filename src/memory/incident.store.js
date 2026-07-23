// In-memory storage for completed incident reports.

const incidents = [];

export function saveIncident(incident) {
  incidents.push(incident);
  return incident;
}

export function getAllIncidents() {
  return incidents;
}

export function getIncidentById(id) {
  return incidents.find((incident) => incident.id === id) || null;
}
