const isLocal =
  location.hostname === "localhost" ||
  location.hostname === "127.0.0.1";

const socketUrl = isLocal
  ? `ws://${location.host}`
  : `wss://${location.host}/api/ws`;

const socket = new WebSocket(socketUrl);
let currentUser = null;
let websites = [];

const $ = id => document.getElementById(id);

function send(type, data = {}) {
  if (socket.readyState !== WebSocket.OPEN) {
    setStatus("Connecting to Nixis Hub...");
    return;
  }

  socket.send(JSON.stringify({ type, ...data }));
}

function setStatus(message) {
  if ($("authStatus")) $("authStatus").textContent = message;
  if ($("publishStatus")) $("publishStatus").textContent = message;
}

// CONNECTION
socket.addEventListener("open", () => {
  setStatus("Connected to Nixis Hub!");
  send("get_websites");
});

socket.addEventListener("message", event => {
  let message;

  try {
    message = JSON.parse(event.data);
  } catch {
    return setStatus("Invalid server response.");
  }

  switch (message.type) {
    case "auth_success":
      currentUser = message.user;
      showAccount();
      send("get_websites");
      break;

    case "auth_error":
      setStatus(message.message || "Login failed.");
      break;

    case "websites":
      websites = message.websites || [];
      renderWebsites();
      break;

    case "publish_success":
      setStatus("Website published successfully!");
      $("publishForm")?.reset();
      send("get_websites");
      break;

    case "publish_error":
      setStatus(message.message || "Publishing failed.");
      break;

    case "register_success":
      setStatus("Account created! You can now log in.");
      break;

    case "register_error":
      setStatus(message.message || "Registration failed.");
      break;

    case "logout_success":
      currentUser = null;
      showAccount();
      setStatus("You have logged out.");
      break;
  }
});

socket.addEventListener("close", () => {
  setStatus("Disconnected. Restart the server and refresh.");
});

socket.addEventListener("error", () => {
  setStatus("Cannot connect to Nixis Hub server.");
});

// LOGIN — FIXED
$("authForm")?.addEventListener("submit", event => {
  event.preventDefault();

  send("login", {
    username: $("username").value.trim(),
    password: $("password").value
  });
});

// REGISTER
$("registerButton")?.addEventListener("click", () => {
  send("register", {
    username: $("username").value.trim(),
    password: $("password").value
  });
});

// ACCOUNT DISPLAY — FIXED
function showAccount() {
  $("authSection")?.classList.toggle("hidden", !!currentUser);

  $("accountSection")?.classList.toggle("hidden", !currentUser);

  $("ownerArea")?.classList.toggle(
    "hidden",
    currentUser?.role !== "owner"
  );

  if ($("accountName")) {
    $("accountName").textContent = currentUser?.username || "";
  }

  if ($("accountRole")) {
    $("accountRole").textContent =
      currentUser?.role === "owner" ? "OWNER" : "MEMBER";
  }
}

// LOGOUT
$("logoutButton")?.addEventListener("click", () => {
  send("logout");
});

// PUBLISH WEBSITE
$("publishForm")?.addEventListener("submit", event => {
  event.preventDefault();

  if (currentUser?.role !== "owner") {
    return setStatus("Only the verified owner can publish.");
  }

  send("publish_website", {
    title: $("siteTitle").value.trim(),
    url: $("siteUrl").value.trim(),
    description: $("siteDescription").value.trim(),
    cover: $("coverUrl").value.trim()
  });
});

// WEBSITE GRID
function renderWebsites() {
  const grid = $("siteGrid");
  if (!grid) return;

  grid.innerHTML = "";

  if ($("siteCount")) {
    $("siteCount").textContent = `${websites.length} sites`;
  }

  if ($("emptyState")) {
    $("emptyState").hidden = websites.length > 0;
  }

  websites.forEach(site => {
    const card = document.createElement("article");
    card.className = "site-card";

    if (site.cover) {
      const image = document.createElement("img");
      image.src = safeUrl(site.cover);
      image.alt = site.title || "Website cover";
      image.loading = "lazy";
      card.appendChild(image);
    }

    const title = document.createElement("h3");
    title.textContent = site.title || "Untitled";

    const description = document.createElement("p");
    description.textContent = site.description || "";

    const publisher = document.createElement("small");
    publisher.textContent =
      "Published by " + (site.publisher || "Unknown");

    const link = document.createElement("a");
    link.href = safeUrl(site.url);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Visit website";

    card.append(title, description, publisher, link);
    grid.appendChild(card);
  });
}

// URL VALIDATION
function safeUrl(value) {
  try {
    const url = new URL(value);

    return ["https:", "http:"].includes(url.protocol)
      ? url.href
      : "#";
  } catch {
    return "#";
  }
}

showAccount();