import express from "express";
import cors from "cors";
import dotenv from "dotenv";
dotenv.config();

const app = express();

// Render sits behind a proxy – needed so req.ip is the real visitor IP
app.set("trust proxy", 1);

// ===== Settings =====
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL = "openai/gpt-oss-120b";

// Sites allowed to call this server (can be overridden in Render with ALLOWED_ORIGINS, comma separated)
const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGINS ||
  "https://mandylion.co.il,https://www.mandylion.co.il"
)
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

// Old /generate (free-text prompt from the browser) – kept only for the switch-over.
// After the new index.html is live, set ALLOW_LEGACY_GENERATE=false in Render to close it.
const ALLOW_LEGACY_GENERATE = process.env.ALLOW_LEGACY_GENERATE !== "false";

const MAX_TEXT_LENGTH = 4000; // legacy /generate only
const RATE_PER_MINUTE = 10; // per IP
const RATE_PER_HOUR = 60; // per IP

if (!GROQ_API_KEY) {
  console.error("Missing GROQ_API_KEY");
  process.exit(1);
}

// ===== Allowed values – MUST stay in the same order as the lists in index.html =====
const LISTS = {
  "he": {
    "symptoms": [
      "הקאות",
      "שלשול",
      "עצירות",
      "חוסר תיאבון",
      "ירידה במשקל",
      "עלייה חריגה במשקל",
      "עייפות קיצונית",
      "קושי בנשימה",
      "התעטשויות תכופות",
      "הפרשות מהאף",
      "הפרשות מהעיניים",
      "גירודים מרובים",
      "נשירת שיער חריגה",
      "פצעים בעור",
      "נפיחות בגוף",
      "צליעה",
      "חוסר שימוש בארגז חול",
      "דם בשתן",
      "שינויים בהתנהגות",
      "אגרסיביות פתאומית",
      "רעידות",
      "פרכוסים",
      "הרעלה אפשרית",
      "בליעת חפץ זר",
      "חום גבוה",
      "אובדן הכרה",
      "שתייה מוגברת",
      "השתנה מוגברת",
      "כאב בעת מגע",
      "נשימה פה פתוח",
      "בטן נפוחה",
      "ריח רע מהפה",
      "חוסר שיווי משקל",
      "שיעול"
    ],
    "age": [
      "גור (עד שנה)",
      "בוגר (1–10)",
      "קשיש (10+)"
    ],
    "life": [
      "חתול בית",
      "חתול חוץ",
      "בית + חוץ"
    ],
    "duration": [
      "היום בלבד",
      "2–3 ימים",
      "שבוע ומעלה"
    ],
    "notSelected": "לא צוין"
  },
  "en": {
    "symptoms": [
      "Vomiting",
      "Diarrhea",
      "Constipation",
      "Loss of appetite",
      "Weight loss",
      "Unusual weight gain",
      "Extreme fatigue",
      "Breathing difficulty",
      "Frequent sneezing",
      "Nasal discharge",
      "Eye discharge",
      "Excessive scratching",
      "Abnormal hair loss",
      "Skin wounds",
      "Body swelling",
      "Limping",
      "Not using litter box",
      "Blood in urine",
      "Behavior changes",
      "Sudden aggression",
      "Tremors",
      "Seizures",
      "Possible poisoning",
      "Swallowed foreign object",
      "High fever",
      "Loss of consciousness",
      "Excessive drinking",
      "Excessive urination",
      "Pain when touched",
      "Open-mouth breathing",
      "Bloated belly",
      "Bad breath",
      "Loss of balance",
      "Coughing"
    ],
    "age": [
      "Kitten (under 1yr)",
      "Adult (1–10)",
      "Senior (10+)"
    ],
    "life": [
      "Indoor",
      "Outdoor",
      "Indoor + Outdoor"
    ],
    "duration": [
      "Today only",
      "2–3 days",
      "A week or more"
    ],
    "notSelected": "Not specified"
  }
};

const PROMPTS = {
  he: {
    system: `אתה וטרינר מומחה לחתולים בלבד. ענה תמיד בעברית בלבד.
You are a veterinary AI specialized ONLY in cats. Always respond in Hebrew.
CRITICAL RULE: If symptoms include seizures, poisoning, loss of consciousness, breathing difficulty, open-mouth breathing, or swallowed foreign object — urgency level MUST be 4. No exceptions.
CRITICAL RULE: Never return urgency level 1 when 5 or more symptoms are selected.
Always return the urgency as a plain digit (1/2/3/4) on the line immediately after the urgency heading.`,
    labels: { symptoms: "סימפטומים", age: "גיל", life: "סוג חיים", duration: "משך" },
    sections:
      "## רמת דחיפות\n[רק מספר: 1=לא דחוף / 2=בינוני / 3=דחוף / 4=חירום]\n\n## גורמים אפשריים\nרשימה של הגורמים הסבירים ביותר, מהנפוץ לנדיר.\n\n## מה לעשות כעת\nצעדים מעשיים ברורים שהבעלים יכול לעשות.\n\n## סימנים מדאיגים\nאם תראה את אלה — פנה לווטרינר מיד.",
  },
  en: {
    system: `You are a veterinary AI specialized ONLY in cats. Always respond in English.
CRITICAL RULE: If symptoms include seizures, poisoning, loss of consciousness, breathing difficulty, open-mouth breathing, or swallowed foreign object — urgency level MUST be 4. No exceptions.
CRITICAL RULE: Never return urgency level 1 when 5 or more symptoms are selected.
Always return the urgency as a plain digit (1/2/3/4) on the line immediately after the urgency heading.`,
    labels: { symptoms: "Symptoms", age: "Age", life: "Lifestyle", duration: "Duration" },
    sections:
      "## Urgency Level\n[Number only: 1=Not urgent / 2=Moderate / 3=Urgent / 4=Emergency]\n\n## Possible Causes\nList the most likely causes, from common to rare.\n\n## What To Do Now\nClear practical steps the owner can take.\n\n## Warning Signs\nIf you see these — see a vet immediately.",
  },
};

// ===== CORS – only our site =====
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    methods: ["GET", "POST"],
  })
);

// Limit body size so nobody sends us a novel
app.use(express.json({ limit: "20kb" }));

app.use((req, res, next) => {
  console.log("👉", req.method, req.url, req.ip);
  next();
});

// ===== Simple in-memory rate limit (no extra packages) =====
const hits = new Map(); // ip -> array of timestamps

function isRateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60 * 60 * 1000);
  const lastMinute = list.filter((t) => now - t < 60 * 1000).length;
  if (lastMinute >= RATE_PER_MINUTE || list.length >= RATE_PER_HOUR) {
    hits.set(ip, list);
    return true;
  }
  list.push(now);
  hits.set(ip, list);
  return false;
}

// Clean old entries every 10 minutes so memory does not grow
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits) {
    const fresh = list.filter((t) => now - t < 60 * 60 * 1000);
    if (fresh.length) hits.set(ip, fresh);
    else hits.delete(ip);
  }
}, 10 * 60 * 1000);

function originAllowed(req) {
  const origin = req.get("origin");
  return !!origin && ALLOWED_ORIGINS.includes(origin);
}

function rateLimitMessage(lang) {
  return lang === "en"
    ? "Too many requests, please try again in a minute"
    : "יותר מדי בקשות, נסו שוב בעוד דקה";
}

// ===== Groq call (shared) =====
async function askGroq(systemPrompt, userContent) {
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      temperature: 0.3,
      max_tokens: 1024,
    }),
    signal: AbortSignal.timeout(30000), // do not hang forever if Groq is stuck
  });

  const data = await response.json();
  if (!response.ok) {
    // Full details stay in the Render log only, not sent to the browser
    console.error("Groq error:", data);
    return { ok: false };
  }
  return { ok: true, text: data?.choices?.[0]?.message?.content || "" };
}

// Turn an index from the browser into the real text, or null if invalid
function pickOne(list, idx, fallback) {
  if (idx === undefined || idx === null || idx === -1) return fallback;
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) return null;
  return list[idx];
}

// ===== Routes =====
app.get("/", (req, res) => {
  res.send("CATMIND AI ONLINE");
});

// New endpoint: the browser sends only choices (indexes), the prompt is built here
app.post("/analyze", async (req, res) => {
  try {
    if (!originAllowed(req)) return res.status(403).json({ error: "Forbidden" });

    const body = req.body || {};
    const lang = body.lang === "en" ? "en" : "he";
    const L = LISTS[lang];
    const P = PROMPTS[lang];

    // Symptoms: array of unique integer indexes
    const idxs = body.symptoms;
    if (!Array.isArray(idxs) || idxs.length === 0 || idxs.length > L.symptoms.length) {
      return res.status(400).json({ error: lang === "en" ? "Please select symptoms" : "יש לבחור סימפטומים" });
    }
    const unique = [...new Set(idxs)];
    if (!unique.every((i) => Number.isInteger(i) && i >= 0 && i < L.symptoms.length)) {
      return res.status(400).json({ error: "Invalid input" });
    }
    const symptoms = unique.map((i) => L.symptoms[i]);

    const age = pickOne(L.age, body.age, L.notSelected);
    const life = pickOne(L.life, body.life, L.notSelected);
    const duration = pickOne(L.duration, body.duration, L.notSelected);
    if (age === null || life === null || duration === null) {
      return res.status(400).json({ error: "Invalid input" });
    }

    if (isRateLimited(req.ip)) {
      return res.status(429).json({ error: rateLimitMessage(lang) });
    }

    const userContent =
      `${P.labels.symptoms}: ${symptoms.join(", ")}\n` +
      `${P.labels.age}: ${age}\n` +
      `${P.labels.life}: ${life}\n` +
      `${P.labels.duration}: ${duration}\n\n` +
      P.sections;

    const out = await askGroq(P.system, userContent);
    if (!out.ok) return res.status(502).json({ error: "Groq API error" });

    res.json({ result: out.text || (lang === "en" ? "No answer found" : "לא נמצאה תשובה") });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

// Old endpoint – ping always works, free text only while ALLOW_LEGACY_GENERATE is on
app.post("/generate", async (req, res) => {
  try {
    if (!originAllowed(req)) return res.status(403).json({ error: "Forbidden" });

    const { text } = req.body || {};
    if (!text || typeof text !== "string") {
      return res.status(400).json({ error: "Missing text" });
    }

    if (text === "ping") return res.json({ result: "pong" });

    if (!ALLOW_LEGACY_GENERATE) {
      return res.status(410).json({ error: "Gone" });
    }

    if (text.length > MAX_TEXT_LENGTH) {
      return res.status(413).json({ error: "הטקסט ארוך מדי, נסו לקצר" });
    }

    if (isRateLimited(req.ip)) {
      return res.status(429).json({ error: rateLimitMessage("he") });
    }

    const out = await askGroq(PROMPTS.he.system, text);
    if (!out.ok) return res.status(502).json({ error: "Groq API error" });

    res.json({ result: out.text || "לא נמצאה תשובה" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

app.listen(process.env.PORT || 10000, () => {
  console.log("CATMIND SERVER RUNNING");
  console.log("Allowed origins:", ALLOWED_ORIGINS.join(", "));
  console.log("Legacy /generate:", ALLOW_LEGACY_GENERATE ? "ON" : "OFF");
});
