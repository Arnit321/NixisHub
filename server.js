
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = 8080;
const DATA_DIR = path.join(__dirname, "data");
const OWNER_USERNAME = "Arnit";
const OWNER_PASSWORD = process.env.NIXIS_OWNER_PASSWORD;

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const ACCOUNTS_FILE = path.join(DATA_DIR, "accounts.json");
const WEBSITES_FILE = path.join(DATA_DIR, "websites.json");

function load(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function save(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

let accounts = load(ACCOUNTS_FILE);
let websites = load(WEBSITES_FILE);
const sessions = new Map();

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}

function verifyPassword(password, salt, expected) {
  try {
    const actual = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(expected, "hex");

    return stored.length === actual.length &&
      crypto.timingSafeEqual(actual, stored);
  } catch {
    return false;
  }
}

// SECURE OWNER INITIALIZATION
if (OWNER_PASSWORD) {
  if (OWNER_PASSWORD.length < 12 || OWNER_PASSWORD.length > 200) {
    console.error("Owner password must be 12–200 characters.");
    process.exit(1);
  }

  let owner = accounts.find(a =>
    a.username.toLowerCase() === OWNER_USERNAME.toLowerCase()
  );

  if (!owner) {
    owner = {
      username: OWNER_USERNAME,
      ...hashPassword(OWNER_PASSWORD),
      role: "owner"
    };

    accounts.push(owner);
  } else if (owner.role !== "owner") {
    Object.assign(owner, hashPassword(OWNER_PASSWORD));
    owner.role = "owner";
  }

  save(ACCOUNTS_FILE, accounts);
  console.log("Nixis Hub owner account initialized.");
} else {
  console.log("Owner setup skipped: NIXIS_OWNER_PASSWORD is not set.");
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const requested = pathname === "/" ? "/index.html" : pathname;
  const file = path.resolve(__dirname, "." + requested);

  if (!file.startsWith(path.resolve(__dirname) + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  const types = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml"
  };

  fs.readFile(file, (err, content) => {
    if (err) {
      res.writeHead(404);
      return res.end("Not found");
    }

    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream"
    });

    res.end(content);
  });
});

const wss = new WebSocketServer({ server });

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

wss.on("connection", ws => {
  let loggedInUser = null;

  ws.on("message", raw => {
    try {
      const msg = JSON.parse(raw.toString());

      if (!msg || typeof msg !== "object") return;

      if (msg.type === "register") {
        const username = String(msg.username || "").trim();
        const password = String(msg.password || "");

        if (!/^[a-zA-Z0-9_]{3,20}$/.test(username) ||
            password.length < 8 || password.length > 200) {
          return reply(ws, "register_error", {
            message: "Use a 3–20 character username and a password of at least 8 characters."
          });
        }

        if (accounts.some(a =>
          a.username.toLowerCase() === username.toLowerCase()
        )) {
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

      if (msg.type === "login") {
        const username = String(msg.username || "").trim();
        const password = String(msg.password || "");

        const account = accounts.find(a =>
          a.username.toLowerCase() === username.toLowerCase()
        );

        if (!account ||
            !verifyPassword(password, account.salt, account.hash)) {
          return reply(ws, "auth_error", {
            message: "Incorrect username or password."
          });
        }

        loggedInUser = account;
        sessions.set(ws, account);

        return reply(ws, "auth_success", {
          user: {
            username: account.username,
            role: account.role
          }
        });
      }

      if (msg.type === "logout") {
        loggedInUser = null;
        sessions.delete(ws);
        return reply(ws, "logout_success");
      }

      if (msg.type === "get_websites") {
        return reply(ws, "websites", { websites });
      }

      if (msg.type === "publish_website") {
        if (!loggedInUser || loggedInUser.role !== "owner") {
          return reply(ws, "publish_error", {
            message: "Only the verified owner can publish."
          });
        }

        const title = String(msg.title || "").trim();
        const url = String(msg.url || "").trim();
        const description = String(msg.description || "").trim();
        const cover = String(msg.cover || "").trim();

        if (!title || title.length > 100 ||
            description.length > 500 ||
            !validWebsiteUrl(url) ||
            (cover && !validWebsiteUrl(cover))) {
          return reply(ws, "publish_error", {
            message: "Check your title, description, website URL and cover URL."
          });
        }

        websites.unshift({
          id: crypto.randomUUID(),
          title,
          url,
          description,
          cover,
          publisher: loggedInUser.username,
          createdAt: new Date().toISOString()
        });

        save(WEBSITES_FILE, websites);

        reply(ws, "publish_success");

        wss.clients.forEach(client => {
          reply(client, "websites", { websites });
        });
      }
    } catch {
      reply(ws, "error", { message: "Invalid request." });
    }
  });

  ws.on("close", () => {
    sessions.delete(ws);
  });
});

server.listen(PORT, () => {
  console.log(`Nixis Hub running at http://localhost:${PORT}`);
});
