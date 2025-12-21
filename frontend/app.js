const $ = (id) => document.getElementById(id);

// --- ID joueur (stable par navigateur)
const playerId = localStorage.getItem("flippy_playerId") || crypto.randomUUID();
localStorage.setItem("flippy_playerId", playerId);

// --- state
let currentRoomId = null;
let pollTimer = null;
let lastRoom = null;

// ---------- helpers ----------
function setStatus(msg, ok = true) {
  const el = $("status");
  if (!el) return;
  el.innerHTML = ok ? `<span class="good">${msg}</span>` : `<span class="bad">${msg}</span>`;
}

function apiBase() {
  return (localStorage.getItem("flippy_api") || $("apiUrl")?.value || "").trim().replace(/\/+$/, "");
}

function setApi(url) {
  localStorage.setItem("flippy_api", url.trim().replace(/\/+$/, ""));
}

function getName() {
  return (localStorage.getItem("flippy_name") || "").trim();
}

function setName(n) {
  localStorage.setItem("flippy_name", String(n || "").trim());
}

async function apiJson(path, opts = {}) {
  const base = apiBase();
  if (!base) throw new Error("API URL manquante");
  const res = await fetch(base + path, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "API error");
  return json;
}

async function pingApi() {
  const base = apiBase();
  if (!base) throw new Error("API URL manquante");
  const res = await fetch(base + "/");
  const txt = await res.text().catch(() => "");
  if (!res.ok) throw new Error("API non joignable");
  return txt || "OK";
}

// ---------- render ----------
function renderRoom(room) {
  lastRoom = room;

  $("game").style.display = "block";
  $("roomLabel").textContent = currentRoomId || "";
  $("phaseLine").textContent = `Phase: ${room.phase} | Seed: ${room.seedPlayerId ? room.seedPlayerId.slice(0, 6) + "…" : "?"} | Audios: ${room.audioPlayers.length}/${room.players.length}`;

  // joueurs
  $("players").innerHTML = room.players
    .map((p) => {
      const me = p.id === playerId ? " (toi)" : "";
      const has = room.audioPlayers.includes(p.id) ? " ✅" : "";
      return `<li>${p.name}${me}${has}</li>`;
    })
    .join("");

  // blocs (pour l’instant on affiche juste le lobby/seed/mimic/results)
  $("seedBlock").style.display = room.phase === "seed" ? "block" : "none";
  $("mimicBlock").style.display = room.phase === "mimic" ? "block" : "none";
  $("resultsBlock").style.display = room.phase === "results" ? "block" : "none";

  // message seed
  if (room.phase === "seed") {
    const seedName = room.players.find((p) => p.id === room.seedPlayerId)?.name || "Joueur 1";
    const isSeed = room.seedPlayerId === playerId;
    $("seedWho").textContent = isSeed
      ? "C’est toi le seed. Enregistre puis envoie."
      : `C’est ${seedName} qui enregistre. Toi, tu observes (et tu juges intérieurement).`;
  }
}

// ---------- polling ----------
async function poll() {
  if (!currentRoomId) return;
  try {
    const { room } = await apiJson(`/room/${currentRoomId}`);
    renderRoom(room);
  } catch (e) {
    setStatus("Polling error: " + e.message, false);
    stopPoll();
  }
}

function startPoll() {
  stopPoll();
  poll();
  pollTimer = setInterval(poll, 1500);
}

function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

// ---------- actions ----------
async function joinRoom(roomId) {
  const name = $("name").value.trim() || getName() || "Joueur";
  setName(name);

  const { room } = await apiJson(`/room/${roomId}/join`, {
    method: "POST",
    body: JSON.stringify({ name, playerId }),
  });

  currentRoomId = roomId;
  setStatus("Rejoint ✅");
  renderRoom(room);
  startPoll();
}

// ---------- init ----------
window.addEventListener("load", () => {
  // hydrate champs
  $("apiUrl").value = localStorage.getItem("flippy_api") || "";
  $("name").value = getName();
  $("me").textContent = `playerId: ${playerId.slice(0, 8)}…`;

  // si tu veux, petit message
  setStatus("Prête. Renseigne l’API puis crée/rejoins une room.");
});

// ---------- UI handlers ----------
$("saveName").onclick = () => {
  const n = $("name").value.trim();
  if (!n) return setStatus("Mets un pseudo 🙂", false);
  setName(n);
  setStatus("Pseudo enregistré ✅");
};

$("saveApi").onclick = async () => {
  try {
    const url = $("apiUrl").value.trim();
    if (!url) return setStatus("Mets l’URL Render", false);
    setApi(url);
    $("apiUrl").value = apiBase();
    const txt = await pingApi();
    setStatus("API OK ✅ " + txt);
  } catch (e) {
    setStatus("API KO: " + e.message, false);
  }
};

$("createRoom").onclick = async () => {
  try {
    if (!apiBase()) return setStatus("Valide l’API d’abord 👇", false);

    // si pseudo vide, on sauvegarde un fallback
    const n = $("name").value.trim() || getName() || "Joueur";
    $("name").value = n;
    setName(n);

    const { roomId } = await apiJson("/room", { method: "POST", body: JSON.stringify({}) });
    $("roomId").value = roomId;
    setStatus("Room créée ✅ " + roomId);

    // ✅ IMPORTANT : on rejoint tout de suite, sinon aucun joueur n'est ajouté
    await joinRoom(roomId);
  } catch (e) {
    setStatus("Create room error: " + e.message, false);
  }
};

$("joinRoom").onclick = async () => {
  try {
    if (!apiBase()) return setStatus("Valide l’API d’abord 👇", false);

    const roomId = $("roomId").value.trim().toUpperCase();
    if (!roomId) return setStatus("Entre un code room", false);

    await joinRoom(roomId);
  } catch (e) {
    setStatus("Join error: " + e.message, false);
  }
};
