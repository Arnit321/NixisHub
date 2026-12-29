
const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const server = http.createServer();
const wss = new WebSocketServer({
  server,
  maxPayload: 64 * 1024
});

let sqlPromise;

function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing.");
  }

  if (!sqlPromise) {
    sqlPromise = import("@neondatabase/serverless")
      .then(({ neon }) => neon(process.env.DATABASE_URL));
  }

  return sqlPromise;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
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

function reply(ws, type, data = {}) {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify({ type, ...data }));
  }
}

async function ensureOwner(sql) {
  const password = process.env.NIXIS_OWNER_PASSWORD;

  if (!password) return;

  if (password.length < 12 || password.length > 200) {
    throw new Error("Invalid owner password configuration.");
  }

  const result = await sql`
    SELECT id, role FROM accounts
    WHERE LOWER(username) = LOWER('Arnit')
    LIMIT 1
  `;

  if (result.length === 0) {
    const { salt, hash } = hashPassword(password);

    await sql`
      INSERT INTO accounts
      (username, password_salt, password_hash, role)
      VALUES ('Arnit', ${salt}, ${hash}, 'owner')
    `;
  } else if (result[0].role !== "owner") {
    const { salt, hash } = hashPassword(password);

    await sql`
      UPDATE accounts
      SET password_salt = ${salt},
          password_hash = ${hash},
          role = 'owner'
      WHERE id = ${result[0].id}
    `;
  }
}

function validUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

wss.on("connection", ws => {
  let loggedInUser = null;

  ws.on("message", async raw => {
    try {
      const msg = JSON.parse(raw.toString());

      if (!msg || typeof msg !== "object" ||
          typeof msg.type !== "string") return;

      const sql = await getSql();
      await ensureOwner(sql);

      // REGISTER
      if (msg.type === "register") {
        const username = String(msg.username || "").trim();
        const password = String(msg.password || "");

        if (!/^[a-zA-Z0-9_]{3,20}$/.test(username) ||
            password.length < 8 || password.length > 200) {
          return reply(ws, "register_error", {
            message: "Invalid username or password."
          });
        }

        if (username.toLowerCase() === "arnit") {
          return reply(ws, "register_error", {
            message: "That username is reserved."
          });
        }

        const existing = await sql`
          SELECT id FROM accounts
          WHERE LOWER(username) = LOWER(${username})
          LIMIT 1
        `;

        if (existing.length) {
          return reply(ws, "register_error", {
            message: "Username already exists."
          });
        }

        const { salt, hash } = hashPassword(password);

        await sql`
          INSERT INTO accounts
          (username, password_salt, password_hash, role)
          VALUES (${username}, ${salt}, ${hash}, 'member')
        `;

        return reply(ws, "register_success");
      }

      // LOGIN
      if (msg.type === "login") {
        const username = String(msg.username || "").trim();
        const password = String(msg.password || "");

        const rows = await sql`
          SELECT id, username, password_salt,
                 password_hash, role
          FROM accounts
          WHERE LOWER(username) = LOWER(${username})
          LIMIT 1
        `;

        const account = rows[0];

        if (!account ||
            !verifyPassword(
              password,
              account.password_salt,
              account.password_hash
            )) {
          return reply(ws, "auth_error", {
            message: "Incorrect username or password."
          });
        }

        loggedInUser = {
          id: account.id,
          username: account.username,
          role: account.role
        };

        return reply(ws, "auth_success", {
          user: {
            username: account.username,
            role: account.role
          }
        });
      }

      // LOGOUT
      if (msg.type === "logout") {
        loggedInUser = null;
        return reply(ws, "logout_success");
      }

      // GET WEBSITES
      if (msg.type === "get_websites") {
        const websites = await sql`
          SELECT w.id, w.title, w.url,
                 w.description, w.cover_url AS cover,
                 a.username AS publisher,
                 w.created_at AS "createdAt"
          FROM websites w
          LEFT JOIN accounts a ON a.id = w.publisher_id
          ORDER BY w.created_at DESC
        `;

        return reply(ws, "websites", { websites });
      }

      // PUBLISH WEBSITE
      if (msg.type === "publish_website") {
        if (!loggedInUser || loggedInUser.role !== "owner") {
          return reply(ws, "publish_error", {
            message: "Only the owner can publish."
          });
        }

        const title = String(msg.title || "").trim();
        const url = String(msg.url || "").trim();
        const description = String(msg.description || "").trim();
        const cover = String(msg.cover || "").trim();

        if (!title || title.length > 100 ||
            description.length > 500 ||
            !validUrl(url) ||
            (cover && !validUrl(cover))) {
          return reply(ws, "publish_error", {
            message: "Please check your website details."
          });
        }

        await sql`
          INSERT INTO websites
          (title, url, description, cover_url, publisher_id)
          VALUES (
            ${title},
            ${url},
            ${description},
            ${cover},
            ${loggedInUser.id}
          )
        `;

        reply(ws, "publish_success");

        const websites = await sql`
          SELECT w.id, w.title, w.url,
                 w.description, w.cover_url AS cover,
                 a.username AS publisher,
                 w.created_at AS "createdAt"
          FROM websites w
          LEFT JOIN accounts a ON a.id = w.publisher_id
          ORDER BY w.created_at DESC
        `;

        return reply(ws, "websites", { websites });
      }

    } catch (error) {
      console.error("Nixis Hub error:", error.message);

      reply(ws, "error", {
        message: "A server error occurred. Please try again."
      });
    }
  });
});

module.exports = server;
