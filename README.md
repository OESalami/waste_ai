# AI Waste Management Assistant (Ghana) — WhatsApp MVP

**Built for the "Build with Gemma: Ghana" Kaggle hackathon.**

An AI-powered WhatsApp assistant that helps Ghanaian residents **request waste pickup**
and **report waste-related incidents**, entirely through natural conversation —
powered end-to-end by **Gemma 4**. No app, no menus, no database — just
WhatsApp + Gemma 4 + in-memory state.

---

## 1. What Gemma 4 actually does here (not just wrapped API calls)

Gemma 4 (`gemma-4-26b-a4b-it` by default) is the reasoning engine behind every
part of the conversation, not a bolt-on feature:

1. **Conversation understanding** — classifies intent (pickup vs. incident),
   tracks what's already been collected, and decides the next question —
   every single turn.
2. **Multimodal image analysis** — when a resident sends a photo of an
   incident, Gemma 4 analyzes it directly (waste type, severity, flood risk,
   health risk, blocked drain) — genuine multimodal understanding, not a
   separate vision API.
3. **Autonomous authority-routing decision** — for incident reports, Gemma 4
   doesn't just record the report. It decides whether the situation needs to
   be escalated, and to whom: local waste collectors ("Bus Stop Boys"), the
   Accra Metropolitan Assembly (AMA), NADMO, or the Police — based on its own
   reasoning about severity, flood risk, and public safety. This is a real
   agentic decision, not a fixed rule table.

**Important, stated honestly for the judges:** authority routing is
**simulated** for this MVP. Gemma 4's decision is real and is recorded on
every incident, but no actual call or API integration to AMA/NADMO/Police
is made — see `whatsapp.controller.js` for the exact point where a real
integration would be wired in. Likewise, pickup requests are recorded and
confirmed, but no real collector-matching system exists in this MVP — the
resident is told a collector is on the way as a UX simulation, matching the
scope of a 1-day hackathon prototype.

---

## 2. Project Structure

```
ai-waste-assistant/
├── src/
│   ├── server.js                     # Express app entrypoint
│   ├── routes/whatsapp.routes.js     # Webhook + dev routes
│   ├── controllers/whatsapp.controller.js  # Core workflow + authority routing
│   ├── services/
│   │   ├── ai.service.js             # Gemma 4 integration (text + image + schemas)
│   │   ├── whatsapp.service.js       # WhatsApp Cloud API calls
│   │   └── conversation.service.js   # Conversation state helpers
│   ├── memory/
│   │   ├── conversation.store.js     # Map<phoneNumber, conversation>
│   │   ├── pickup.store.js           # Completed pickup requests array
│   │   └── incident.store.js         # Completed incidents array
│   ├── prompts/waste-agent.prompt.js # System prompt + authority-routing logic
│   └── utils/
│       ├── reference-generator.js    # PK-000x / INC-000x counters
│       └── error-handler.js          # AppError + fallback copy
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

---

## 3. Installation

Requires Node.js 18+.

```bash
cd waste_ai
npm install
```

## 4. Environment Setup

```bash
cp .env.example .env
```

Fill in `.env`:

```env
PORT=3000

WHATSAPP_VERIFY_TOKEN=choose_any_random_string
WHATSAPP_ACCESS_TOKEN=your_meta_access_token
WHATSAPP_PHONE_NUMBER_ID=your_phone_number_id
WHATSAPP_API_VERSION=v21.0

GEMINI_API_KEY=your_google_ai_studio_api_key
GEMMA_MODEL=gemma-4-26b-a4b-it
```

The server will still boot without these set (it prints a warning), but any
WhatsApp send or Gemma call will fail until they're filled in.

---

## 5. Gemma 4 / Google AI Studio Configuration

1. Go to [aistudio.google.com](https://aistudio.google.com/), sign in with any Google account, and create a free API key. No credit card required.
2. Put it in `.env` as `GEMINI_API_KEY` (the same AI Studio key works for both Gemini and hosted Gemma models — Google's naming, not ours).
3. `GEMMA_MODEL` defaults to `gemma-4-26b-a4b-it`, which supports text, image input, and structured JSON output — no separate vision model is needed.
4. **Note on structured output:** unlike Gemini, Gemma 4 has been observed to need a full `responseSchema` (not just `responseMimeType`) to reliably return clean JSON — both are set in `ai.service.js`.

---

## 6. Running the Server

```bash
npm start
```

or, for auto-restart on file changes:

```bash
npm run dev
```

You should see:

```
AI Waste Assistant server running on port 3000
```

---

## 7. Testing the Webhook

**Verification (GET):**

```bash
curl "http://localhost:3000/webhook?hub.mode=subscribe&hub.verify_token=YOUR_VERIFY_TOKEN&hub.challenge=12345"
# → should return: 12345
```

**Simulated incoming text message (POST)** — mimics what Meta sends:

```bash
curl -X POST http://localhost:3000/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "entry": [{
      "changes": [{
        "value": {
          "messages": [{
            "from": "233241234567",
            "type": "text",
            "text": { "body": "I want someone to pick up my waste" }
          }]
        }
      }]
    }]
  }'
```

---

## 8. Testing a Pickup Request (end-to-end conversation)

Send these as separate `POST /api/whatsapp/webhook` calls (same `from` number), in order:

1. `"I want someone to pick up my waste"`
2. `"Household waste"`
3. `"Three large bags"`
4. `"Madina near Shell Station"`
5. `"ASAP"`

After step 5, check:

```bash
curl http://localhost:3000/api/pickups
```

You should see a completed record with a `PK-0001`-style reference. Because
the pickup time was "ASAP," the WhatsApp confirmation will say a collector
is on the way in a few minutes (simulated — see Section 1). A scheduled
time like `"Saturday at 2pm"` instead reflects that schedule back to the
resident.

---

## 9. Testing an Incident Report (with authority routing)

1. Send a text message: `"There is a huge pile of waste blocking the gutter"`.
2. Send an **image** message (`message.type: "image"`, with a real WhatsApp `media.id` — this requires a real WhatsApp message, since local `curl` can't fabricate valid media IDs). Gemma 4 will:
   - Analyze the photo directly (waste type, severity, flood risk, blocked drain)
   - Fold that analysis into the next conversational turn
   - Decide, once enough information is known, whether to simply record the report or escalate it — and to which authority
3. Reply with a location: `"Madina near Shell Station"`.

Check the result:

```bash
curl http://localhost:3000/api/incidents
```

You should see a completed record with an `INC-0001`-style reference, an
`analysis` object from the image, and an `authorityDecision` object showing
Gemma 4's routing decision and its reasoning.

---

## 10. How Conversation Memory Works

- Every WhatsApp phone number maps to one conversation object, held in a
  plain `Map` (`src/memory/conversation.store.js`).
- Each conversation tracks `intent`, `status`, collected `data`, message
  history, and (for incident reports) a `pendingImage`.
- On every incoming message, the controller fetches (or creates) the
  conversation, sends it — along with the new message — to Gemma 4, and
  merges the returned `data` back into conversation state.
- Once Gemma 4 marks a workflow `"completed"`, the controller saves a
  permanent record (into `pickup.store.js` or `incident.store.js`) and
  calls `clearConversation()`, so the next message from that number starts fresh.
- All of this lives only in process memory — restarting the server clears
  everything currently in-flight.

---

## 11. How Image Analysis Works

1. WhatsApp delivers an `image` message containing a `media.id`.
2. `whatsapp.service.js` resolves that ID into a short-lived, authenticated
   media URL, downloads the raw bytes, and base64-encodes them.
3. `ai.service.js` sends the base64 image inline to **Gemma 4**
   (`analyzeIncidentImage`), with a dedicated prompt and a strict
   `responseSchema` requesting waste type, size, severity, flood risk,
   health risk, blocked-drain status, and a summary — using `"unknown"`
   whenever something can't be reasonably determined from the photo.
4. That analysis feeds into a normal conversational turn
   (`processTextMessage`) so Gemma 4 can fold it into the incident's data,
   decide what's still missing, and — once enough is known — make the
   authority-routing decision.

---

## 12. How Authority Routing Works

Once an incident report has enough information (image analysis, location,
description), Gemma 4 returns an `authorityDecision` object:

```json
{
  "action": "RECORD_ONLY" | "ESCALATE",
  "authority": "NONE" | "BUS_STOP_BOYS" | "AMA" | "NADMO" | "POLICE",
  "reasoning": "one short sentence explaining why"
}
```

The exact decision guidance given to Gemma 4 lives in
`src/prompts/waste-agent.prompt.js` under `AUTHORITY ROUTING`. In short:

- **RECORD_ONLY** — minor issue, no urgency.
- **BUS_STOP_BOYS** — moderate dumping/accumulation needing cleanup, not hazardous.
- **AMA** — sanitation infrastructure issues too large for informal collection.
- **NADMO** — high flood risk or disaster-adjacent danger.
- **POLICE** — immediate danger to life/safety or suspected criminal activity.

This decision is stored on the incident record and reflected in the
resident's confirmation message. As stated in Section 1, no real call or
API integration is made in this MVP — this is the decision-and-routing
logic that a production version would plug into a real reporting channel.

---

## 13. Migrating From Memory to a Real Database

The store modules (`conversation.store.js`, `pickup.store.js`,
`incident.store.js`) are the only places that touch storage directly —
everything else calls their exported functions. To migrate later:

1. Pick a database (Convex, Postgres, MongoDB, etc.).
2. Reimplement each store module's exported functions using that database's
   client, keeping the same function signatures.
3. Swap base64 image storage for real object storage (S3, Cloudinary, etc.).
4. No changes are needed in `controllers/`, `services/ai.service.js`, or
   `services/whatsapp.service.js`.

---

## 14. Notes & Limitations (by design, for this hackathon MVP)

- No frontend, dashboard, database, authentication, or payment integration.
- No real collector dispatch or authority integration — both are simulated,
  stated explicitly above and in code comments for judge transparency.
- Audio, video, documents, and stickers are gracefully ignored with a
  friendly "I can only understand text and photos" message.
- The `/api/pickups`, `/api/incidents`, and `/api/conversations/:phoneNumber`
  endpoints are for local development/debugging only — no auth, not for
  public exposure as-is.
