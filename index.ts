import { serve } from "bun";
import { Database } from "bun:sqlite";

interface TrackerPayload {
  email?: string;
  created_at?: string;
  [key: string]: unknown;
}

interface QueuedEvent {
  user_id: string | null;
  email?: string;
  created_at?: string;
  cookieAssigned: boolean;
  payload: TrackerPayload;
  received_at: string;
}

const DB_PATH = "tracker.db";
const COOKIE_NAME = "user_id";

const db = new Database(DB_PATH);
db.run(`
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    email TEXT,
    created_at TEXT,
    payload TEXT NOT NULL,
    cookie_assigned INTEGER NOT NULL,
    received_at TEXT NOT NULL
  )
`);

const insertEvent = db.prepare(`
  INSERT INTO events (user_id, email, created_at, payload, cookie_assigned, received_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);

const queue: QueuedEvent[] = [];
let processing = false;

function parseCookies(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) return {};
  return Object.fromEntries(
    cookieHeader.split(";").map((part) => {
      const [name, ...rest] = part.trim().split("=");
      return [name, decodeURIComponent(rest.join("="))];
    }),
  );
}

function createUserId(): string {
  return crypto.randomUUID();
}

function enqueue(event: QueuedEvent) {
  queue.push(event);
  if (!processing) {
    processing = true;
    void processQueue();
  }
}

async function processQueue() {
  while (queue.length > 0) {
    const event = queue.shift();
    if (!event) continue;

    try {
      insertEvent.run(
        event.user_id,
        event.email ?? null,
        event.created_at ?? null,
        JSON.stringify(event.payload),
        event.cookieAssigned ? 1 : 0,
        event.received_at,
      );
    } catch (error) {
      console.error("Failed to persist tracker event:", error, event);
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  processing = false;
}

function buildResponse(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cookie) {
    headers["Set-Cookie"] = cookie;
  }
  return new Response(JSON.stringify(body), {
    status: 202,
    headers,
  });
}

async function handleTrack(request: Request) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  let payload: TrackerPayload;
  try {
    payload = (await request.json()) as TrackerPayload;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const cookies = parseCookies(request.headers.get("cookie"));
  let userId = cookies[COOKIE_NAME] ?? null;
  let cookieHeader: string | undefined;
  let cookieAssigned = false;

  if (payload.email && payload.created_at) {
    if (!userId) {
      userId = createUserId();
      cookieHeader = `${COOKIE_NAME}=${encodeURIComponent(userId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}`;
      cookieAssigned = true;
    }
  }

  enqueue({
    user_id: userId,
    email: typeof payload.email === "string" ? payload.email : undefined,
    created_at: typeof payload.created_at === "string" ? payload.created_at : undefined,
    cookieAssigned,
    payload,
    received_at: new Date().toISOString(),
  });

  return buildResponse(
    {
      queued: true,
      user_id: userId,
      cookie_assigned: cookieAssigned,
    },
    cookieHeader,
  );
}

serve({
  port: 3000,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/track") {
      return handleTrack(request);
    }

    return new Response(JSON.stringify({ message: "Tracker API is running" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  },
});

console.log("Tracker API running on http://localhost:3000");