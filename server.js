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

const MAX_TEXT_LENGTH = 4000; // max characters per request
const RATE_PER_MINUTE = 10; // per IP
const RATE_PER_HOUR = 60; // per IP

if (!GROQ_API_KEY) {
  console.error("Missing GROQ_API_KEY");
  process.exit(1);
}

// ===== CORS – only our site =====
app.use(
  cors({
    origin: (origin, callback) => {
      // No Origin (health checks, Render, curl) – allowed for GET only, checked again below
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

// ===== Routes =====
app.get("/", (req, res) => {
  res.send("CATMIND AI ONLINE");
});

app.post("/generate", async (req, res) => {
  try {
    // Block POST requests that do not come from our site
    const origin = req.get("origin");
    if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { text } = req.body || {};
    if (!text || typeof text !== "string") {
      return res.status(400).json({ error: "Missing text" });
    }

    // Wake-up ping – does not count toward the limit and does not cost tokens
    if (text === "ping") return res.json({ result: "pong" });

    if (text.length > MAX_TEXT_LENGTH) {
      return res.status(413).json({ error: "הטקסט ארוך מדי, נסו לקצר" });
    }

    if (isRateLimited(req.ip)) {
      return res
        .status(429)
        .json({ error: "יותר מדי בקשות, נסו שוב בעוד דקה" });
    }

    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            {
              role: "system",
              content: `You are a veterinary AI specialized ONLY in cats. Always respond in Hebrew.
CRITICAL RULE: If symptoms include seizures, poisoning, loss of consciousness, breathing difficulty, open-mouth breathing, or swallowed foreign object — urgency level MUST be 4. No exceptions.
CRITICAL RULE: Never return urgency level 1 when 5 or more symptoms are selected.
Always return the urgency as a plain digit (1/2/3/4) on the line immediately after the urgency heading.`,
            },
            {
              role: "user",
              content: text,
            },
          ],
          temperature: 0.3,
          max_tokens: 1024,
        }),
        signal: AbortSignal.timeout(30000), // do not hang forever if Groq is stuck
      }
    );

    const data = await response.json();

    if (!response.ok) {
      // Full details stay in the Render log only, not sent to the browser
      console.error("Groq error:", data);
      return res.status(502).json({ error: "Groq API error" });
    }

    const output = data?.choices?.[0]?.message?.content || "לא נמצאה תשובה";
    res.json({ result: output });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

app.listen(process.env.PORT || 10000, () => {
  console.log("CATMIND SERVER RUNNING");
  console.log("Allowed origins:", ALLOWED_ORIGINS.join(", "));
});
