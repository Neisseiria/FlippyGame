const $ = (id) => document.getElementById(id);

// --- ID joueur (stable)
const playerId = localStorage.getItem("flippy_playerId") || crypto.randomUUID();
localStorage.setItem("flippy_playerId", playerId);

// --- state
let currentRoomId = null;
let pollTimer = null;
let lastRoom = null;

// pending blobs (preview avant envoi)
let pendingSeedBlob = null;
let pendingMineBlob = null;

// recorder state
let recStream = null;
let recMediaRecorder = null;
let recChunks = [];
let recTimer = null;
let recStartTs = 0;
let recAutoStopTimeout = null;
let recMode = null; // "seed" | "mine"

// ---------- helpers ----------
function setStatus(msg, ok = true) {
  const el = $("status");
  if (!el) return;
  el.innerHTML = ok ? `<span class="good">${msg}</span>` : `<span class="bad">${msg}</span>`;
}

function apiBase() {
  return (localStorage.getItem("flippy_api") || $("apiUrl")?.value || "")
    .trim()
    .replace(/\/+$/, "");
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

function attachAudio(el, blobOrUrl, label = "Preview") {
  const url = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
  el.innerHTML = `<div class="muted">${label}</div><audio controls src="${url}"></audio>`;
}

async function uploadAudio(roomId, blob) {
  const base = apiBase();
  const fd = new FormData();
  fd.append("playerId", playerId);
  fd.append("audio", blob, "clip.webm");

  const res = await fetch(base + `/room/${roomId}/audio`, {
    method: "POST",
    body: fd,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json?.error || "Upload error");
  return json; // { room }
}

// ---------- recording ----------
function setRecordUi(mode, isRecording) {
  if (mode === "seed") {
    $("recSeed").disabled = isRecording;
    $("stopSeed").disabled = !isRecording;
  } else if (mode === "mine") {
    $("recMine").disabled = isRecording;
    $("stopMine").disabled = !isRecording;
  }
}

function setCountdown(mode, text) {
  if (mode === "seed") $("seedCountdown").textContent = text;
  if (mode === "mine") $("mineCountdown").textContent = text;
}

function clearCountdown(mode) {
  setCountdown(mode, "");
}

function stopIfRecording() {
  try {
    if (recMediaRecorder && recMediaRecorder.state !== "inactive") recMediaRecorder.stop();
  } catch {}
  try {
    if (recStream) recStream.getTracks().forEach((t) => t.stop());
  } catch {}
  recStream = null;
  recMediaRecorder = null;
  recChunks = [];
  recMode = null;

  if (recTimer) clearInterval(recTimer);
  recTimer = null;

  if (recAutoStopTimeout) clearTimeout(recAutoStopTimeout);
  recAutoStopTimeout = null;
}

async function startRecording(mode) {
  // sécurité
  stopIfRecording();

  recMode = mode;

  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    setStatus("Micro indisponible (autorisation ? micro branché ?) ❌", false);
    throw e;
  }

  // certains navigateurs n'aiment pas un mimeType forcé, donc on laisse par défaut
  recChunks = [];
  recMediaRecorder = new MediaRecorder(recStream);

  recMediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) recChunks.push(e.data);
  };

  recMediaRecorder.onstop = () => {
    const blob = new Blob(recChunks, { type: "audio/webm" });

    if (mode === "seed") {
      pendingSeedBlob = blob;
      attachAudio($("seedAudio"), blob, "Preview (local)");
      $("seedControls").style.display = "flex";
      setStatus("Preview prête. Tu peux Envoyer ✅");
    } else {
      pendingMineBlob = blob;
      attachAudio($("mineAudio"), blob, "Preview (local)");
      $("mineControls").style.display = "flex";
      setStatus("Preview prête. Tu peux Envoyer ✅");
    }

    clearCountdown(mode);
    setRecordUi(mode, false);

    // cleanup stream
    try {
      if (recStream) recStream.getTracks().forEach((t) => t.stop());
    } catch {}
    recStream = null;
    recMediaRecorder = null;
    recChunks = [];
    recMode = null;
  };

  // start
  recStartTs = Date.now();
  setRecordUi(mode, true);

  // timer UI
  setCountdown(mode, "🎙️ 0.0s");
  recTimer = setInterval(() => {
    const s = (Date.now() - recStartTs) / 1000;
    setCountdown(mode, `🎙️ ${s.toFixed(1)}s (max 5.0)`);
  }, 100);

  recMediaRecorder.start();

  // auto-stop à 5s
  recAutoStopTimeout = setTimeout(() => {
    try {
      if (recMediaRecorder && recMediaRecorder.state !== "inactive") recMediaRecorder.stop();
    } catch {}
  }, 5000);
}

function stopRecording(mode) {
  if (!recMediaRecorder) return;
  if (recMode !== mode) return;

  try {
    if (recMediaRecorder.state !== "inactive") recMediaRecorder.stop();
  } catch {}
  if (recTimer) clearInterval(recTimer);
  recTimer = null;
  if (recAutoStopTimeout) clearTimeout(recAutoStopTimeout);
  recAutoStopTimeout = null;

  setCountdown(mode, "⏹️ Stop…");
}

// ---------- render ----------
function renderRoom(room) {
  lastRoom = room;

  $("game").style.display = "block";
  $("roomLabel").textContent = currentRoomId || "";
  $("phaseLine").textContent = `Phase: ${room.phase} | Audios: ${room.audioPlayers.length}/${room.players.length}`;

  $("players").innerHTML = room.players
    .map((p) => {
      const me = p.id === playerId ? " (toi)" : "";
      const has = room.audioPlayers.includes(p.id) ? " ✅" : "";
      return `<li>${p.name}${me}${has}</li>`;
    })
    .join("");

  // blocs
  $("seedBlock").style.display = room.phase === "seed" ? "block" : "none";
  $("mimicBlock").style.display = room.phase === "mimic" ? "block" : "none";
  $("resultsBlock").style.display = room.phase === "results" ? "block" : "none";

  const isSeed = room.seedPlayerId === playerId;

  // Seed phase
  if (room.phase === "seed") {
    const seedName = room.players.find((p) => p.id === room.seedPlayerId)?.name || "Joueur 1";
    $("seedWho").textContent = isSeed
      ? "C’est toi le seed. Enregistre, écoute, puis envoie."
      : `C’est ${seedName} qui enregistre. Toi tu attends.`;

    // le seed seul peut enregistrer
    $("recSeed").disabled = !isSeed;
    $("stopSeed").disabled = true;
    if (!isSeed) {
      $("seedControls").style.display = "none";
      pendingSeedBlob = null;
      $("seedAudio").innerHTML = "";
    }
  }

  // Mimic phase
  if (room.phase === "mimic") {
    // le seed ne joue pas en mimic
    $("recMine").disabled = isSeed;
    $("stopMine").disabled = true;

    if (isSeed) {
      $("mineControls").style.display = "none";
      pendingMineBlob = null;
      $("mineAudio").innerHTML = `<div class="muted">Tu es seed. Laisse les autres faire.</div>`;
    }
  }

  // si on sort des phases, on nettoie les previews
  if (room.phase !== "seed") {
    $("seedControls").style.display = "none";
    pendingSeedBlob = null;
    $("seedAudio").innerHTML = "";
    $("stopSeed").disabled = true;
  }
  if (room.phase !== "mimic") {
    $("mineControls").style.display = "none";
    pendingMineBlob = null;
    // ne wipe pas systématiquement mineAudio en results (ça peut servir), mais ok simple :
    if (room.phase !== "results") $("mineAudio").innerHTML = "";
    $("stopMine").disabled = true;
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
  $("apiUrl").value = localStorage.getItem("flippy_api") || "";
  $("name").value = getName();
  $("me").textContent = `playerId: ${playerId.slice(0, 8)}…`;

  setStatus("Prête. Valide l’API puis crée/rejoins une room.");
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

    const n = $("name").value.trim() || getName() || "Joueur";
    $("name").value = n;
    setName(n);

    const { roomId } = await apiJson("/room", { method: "POST", body: JSON.stringify({}) });
    $("roomId").value = roomId;
    setStatus("Room créée ✅ " + roomId);

    await joinRoom(roomId); // auto-join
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

// ----- recording buttons -----
$("recSeed").onclick = async () => {
  try {
    $("seedControls").style.display = "none";
    $("seedAudio").innerHTML = "";
    pendingSeedBlob = null;
    setStatus("Enregistrement seed…");
    await startRecording("seed");
  } catch (e) {
    // déjà status dans startRecording
  }
};

$("stopSeed").onclick = () => {
  stopRecording("seed");
};

$("redoSeed").onclick = () => {
  pendingSeedBlob = null;
  $("seedAudio").innerHTML = "";
  $("seedControls").style.display = "none";
  setStatus("OK, refais un seed 😄");
};

$("sendSeed").onclick = async () => {
  try {
    if (!currentRoomId) return setStatus("Pas de room", false);
    if (!pendingSeedBlob) return setStatus("Aucun enregistrement à envoyer", false);

    setStatus("Upload seed…");
    const out = await uploadAudio(currentRoomId, pendingSeedBlob);
    pendingSeedBlob = null;
    $("seedControls").style.display = "none";
    setStatus("Seed envoyé ✅");
    renderRoom(out.room);
  } catch (e) {
    setStatus("Send seed error: " + e.message, false);
  }
};

$("recMine").onclick = async () => {
  try {
    $("mineControls").style.display = "none";
    $("mineAudio").innerHTML = "";
    pendingMineBlob = null;
    setStatus("Enregistrement tentative…");
    await startRecording("mine");
  } catch (e) {}
};

$("stopMine").onclick = () => {
  stopRecording("mine");
};

$("redoMine").onclick = () => {
  pendingMineBlob = null;
  $("mineAudio").innerHTML = "";
  $("mineControls").style.display = "none";
  setStatus("On efface, on refait 😄");
};

$("sendMine").onclick = async () => {
  try {
    if (!currentRoomId) return setStatus("Pas de room", false);
    if (!pendingMineBlob) return setStatus("Aucun enregistrement à envoyer", false);

    setStatus("Upload tentative…");
    const out = await uploadAudio(currentRoomId, pendingMineBlob);
    pendingMineBlob = null;
    $("mineControls").style.display = "none";
    setStatus("Tentative envoyée ✅");
    renderRoom(out.room);
  } catch (e) {
    setStatus("Send error: " + e.message, false);
  }
};

// Reset
$("reset").onclick = async () => {
  try {
    const { room } = await apiJson(`/room/${currentRoomId}/reset`, { method: "POST", body: JSON.stringify({}) });
    setStatus("Room reset ✅");
    renderRoom(room);
  } catch (e) {
    setStatus("Reset error: " + e.message, false);
  }
};
