const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

// ==========================================
// NIXIS HUB CONFIGURATION
// ==========================================

const PORT = Number(process.env.PORT) || 8080;
const DATA_DIR = path.join(__dirname, "data");

const OWNER_USERNAME = "Arnit";
const OWNER_PASSWORD = process.env.NIXIS_OWNER_PASSWORD;

const MAX_WS_PAYLOAD = 64 * 1024;

// Only these files can be accessed through the browser.
const PUBLIC_FILES = new Set([
  "/index.html",
  "/styles.css",
  "/script.js"
]);

// ==========================================
// DATABASE SETUP
// ==========================================

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const WEBSITES_FILE = path.join(DATA_DIR, "websites.json");

function load(file) {
  if (!fs.existsSync(file)) {
    return [];
  }

  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));

    if (!Array.isArray(data)) {
      throw new Error("Database must contain an array.");
    }

    return data;
  } catch (error) {
    console.error(`Could not read ${path.basename(file)}:`, error.message);
    process.exit(1);
  }
}

function save(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}

let accounts = load(ACCOUNTS_FILE);
let websites = load(WEBSITES_FILE);

// ==========================================
// PASSWORD SECURITY
// ==========================================

function hashPassword(
  password,
  salt = crypto.randomBytes(16).toString("hex")
) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");

  return { salt, hash };
}

function verifyPassword(password, salt, expected) {
  try {
    if (
      typeof salt !== "string" ||
      typeof expected !== "string" ||
      !/^[a-f0-9]{128}$/i.test(expected)
    ) {
      return false;
    }

    const actual = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(expected, "hex");

    return (
      stored.length === actual.length &&
      crypto.timingSafeEqual(actual, stored)
    );
  } catch {
    return false;
  }
}

// ==========================================
// OWNER ACCOUNT INITIALIZATION
// ==========================================

if (OWNER_PASSWORD) {
  if (
    OWNER_PASSWORD.length < 12 ||
    OWNER_PASSWORD.length > 200
  ) {
    console.error("Owner password must be 12–200 characters.");
    process.exit(1);
  }

  let owner = accounts.find(
    account =>
      typeof account.username === "string" &&
      account.username.toLowerCase() === OWNER_USERNAME.toLowerCase()
  );

  if (!owner) {
    owner = {
      username: OWNER_USERNAME,
      ...hashPassword(OWNER_PASSWORD),
      role: "owner"
    };

    accounts.push(owner);
    console.log("New Nixis Hub owner account created.");
  } else {
    owner.role = "owner";

    // Update the password only if it has changed.
    if (
      !verifyPassword(
        OWNER_PASSWORD,
        owner.salt,
        owner.hash
      )
    ) {
      Object.assign(owner, hashPassword(OWNER_PASSWORD));
      console.log("Nixis Hub owner password updated.");
    } else {
      console.log("Existing owner password verified.");
    }
  }

  save(ACCOUNTS_FILE, accounts);
} else {
  const ownerExists = accounts.some(
    account =>
      typeof account.username === "string" &&
      account.username.toLowerCase() === OWNER_USERNAME.toLowerCase() &&
      account.role === "owner"
  );

  if (ownerExists) {
    console.log("Existing Nixis Hub owner account found.");
  } else {
    console.log(
      "Owner setup required. Set NIXIS_OWNER_PASSWORD to initialize it."
    );
  }
}

// ==========================================
// HTTP SERVER — PUBLIC FILE ALLOWLIST
// ==========================================

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    return res.end("Method not allowed");
  }

  let pathname;

  try {
    pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname
    );
  } catch {
    res.writeHead(400);
    return res.end("Bad request");
  }

  const requested = pathname === "/" ? "/index.html" : pathname;

  // Never expose database, server or configuration files.
  if (!PUBLIC_FILES.has(requested)) {
    res.writeHead(404);
    return res.end("Not found");
  }

  const file = path.join(__dirname, requested.slice(1));

  fs.readFile(file, (error, content) => {
    if (error) {
      res.writeHead(404);
      return res.end("Not found");
    }

    res.writeHead(200, {
      "Content-Type":
        CONTENT_TYPES[path.extname(file)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store"
    });

    if (req.method === "HEAD") {
      return res.end();
    }

    res.end(content);
  });
});

// ==========================================
// WEBSOCKET SERVER
// ==========================================

const wss = new WebSocketServer({
  server,
  maxPayload: MAX_WS_PAYLOAD
});

function reply(ws, type, data = {}) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ type, ...data }));
  }
}

function validWebsiteUrl(value) {
  try {
    const url = new URL(value);

    return ["http:", "https:"].includes(url.protocol);
  } catch {
    return false;
  }
}

// ==========================================
// WEBSOCKET HEARTBEAT
// ==========================================

const heartbeat = setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) {
      return ws.terminate();
    }

    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on("close", () => {
  clearInterval(heartbeat);
});

// ==========================================
// CLIENT CONNECTIONS
// ==========================================

wss.on("connection", ws => {
  let loggedInUser = null;

  ws.isAlive = true;

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("error", error => {
    console.error("WebSocket error:", error.message);
  });

  ws.on("message", raw => {
    try {
      const msg = JSON.parse(raw.toString());

      if (
        !msg ||
        typeof msg !== "object" ||
        Array.isArray(msg)
      ) {
        return reply(ws, "error", {
          message: "Invalid request."
        });
      }

      // ======================================
      // REGISTER
      // ======================================

      if (msg.type === "register") {
        const username = String(msg.username || "").trim();
        const password = String(msg.password || "");

        if (
          !/^[a-zA-Z0-9_]{3,20}$/.test(username) ||
          password.length < 8 ||
          password.length > 200
        ) {
          return reply(ws, "register_error", {
            message:
              "Use a 3–20 character username and a password of at least 8 characters."
          });
        }

        const exists = accounts.some(
          account =>
            account.username.toLowerCase() === username.toLowerCase()
        );

        if (exists) {
          return reply(ws, "register_error", {
            message: "Username already exists."
          });
        }

        accounts.push({
          username,
          ...hashPassword(password),
          role: "member"
        });

        save(ACCOUNTS_FILE, accounts);

        return reply(ws, "register_success");
      }

      // ======================================
      // LOGIN
      // ======================================

      if (msg.type === "login") {
        const username = String(msg.username || "").trim();
        const password = String(msg.password || "");

        const account = accounts.find(
          item =>
            item.username.toLowerCase() === username.toLowerCase()
        );

        if (
          !account ||
          !verifyPassword(password, account.salt, account.hash)
        ) {
          return reply(ws, "auth_error", {
            message: "Incorrect username or password."
          });
        }

        loggedInUser = account;

        return reply(ws, "auth_success", {
          user: {
            username: account.username,
            role: account.role
          }
        });
      }

      // ======================================
      // LOGOUT
      // ======================================

      if (msg.type === "logout") {
        loggedInUser = null;

        return reply(ws, "logout_success");
      }

      // ======================================
      // GET WEBSITES
      // ======================================

      if (msg.type === "get_websites") {
        return reply(ws, "websites", {
          websites
        });
      }

      // ======================================
      // PUBLISH WEBSITE — OWNER ONLY
      // ======================================

      if (msg.type === "publish_website") {
        if (
          !loggedInUser ||
          loggedInUser.role !== "owner"
        ) {
          return reply(ws, "publish_error", {
            message: "Only the verified owner can publish."
          });
        }

        const title = String(msg.title || "").trim();
        const url = String(msg.url || "").trim();
        const description = String(msg.description || "").trim();
        const cover = String(msg.cover || "").trim();

        if (
          !title ||
          title.length > 100 ||
          description.length > 500 ||
          !validWebsiteUrl(url) ||
          (cover && !validWebsiteUrl(cover))
        ) {
          return reply(ws, "publish_error", {
            message:
              "Check your title, description, website URL and cover URL."
          });
        }

        const website = {
          id: crypto.randomUUID(),
          title,
          url,
          description,
          cover,
          publisher: loggedInUser.username,
          createdAt: new Date().toISOString()
        };

        websites.unshift(website);

        save(WEBSITES_FILE, websites);

        reply(ws, "publish_success");

        // Update every connected visitor.
        wss.clients.forEach(client => {
          reply(client, "websites", { websites });
        });

        return;
      }
    } catch (error) {
      console.error("Message handling error:", error.message);

      reply(ws, "error", {
        message: "Invalid request."
      });
    }
  });

  ws.on("close", () => {
    loggedInUser = null;
  });
});

// ==========================================
// START SERVER
// ==========================================

server.listen(PORT, () => {
  console.log("--------------------------------");
  console.log("       NIXIS HUB SERVER");
  console.log("--------------------------------");
  console.log(`Website: http://localhost:${PORT}`);
  console.log("WebSocket: Ready");
  console.log("Database: Ready");
  console.log("Heartbeat: Enabled");
  console.log("--------------------------------");
});