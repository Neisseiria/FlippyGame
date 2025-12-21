const $ = id => document.getElementById(id);

const playerId = localStorage.getItem("flippy_playerId") || crypto.randomUUID();
localStorage.setItem("flippy_playerId", playerId);

let currentRoomId = null;
let pollTimer = null;
let lastRoom = null;

let recorder = null;
let chunks = [];
let stream = null;
let pendingBlob = null;

// ---------- utils ----------
function setStatus(msg, ok=true) {
  $("status").innerHTML = ok ? msg : `<span style="color:red">${msg}</span>`;
}

function apiBase() {
  return localStorage.getItem("flippy_api") || $("apiUrl").value.trim();
}

function setApi(url) {
  localStorage.setItem("flippy_api", url.replace(/\/+$/,""));
}

async function api(path, opts={}) {
  const res = await fetch(apiBase() + path, {
    headers: { "Content-Type":"application/json" },
    ...opts
  });
  return res.json();
}

// ---------- recorder ----------
async function startRec(counterEl) {
  stream = await navigator.mediaDevices.getUserMedia({ audio:true });
  recorder = new MediaRecorder(stream);
  chunks = [];

  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.start();

  let t = 0;
  counterEl.textContent = "🎙️ 0.0s";
  const timer = setInterval(() => {
    t += 0.1;
    counterEl.textContent = `🎙️ ${t.toFixed(1)}s`;
  }, 100);

  setTimeout(() => stopRec(counterEl, timer), 5000);
  return timer;
}

function stopRec(counterEl, timer) {
  if (!recorder) return;
  recorder.stop();
  stream.getTracks().forEach(t => t.stop());
  clearInterval(timer);
  counterEl.textContent = "✅ Terminé";

  recorder.onstop = () => {
    pendingBlob = new Blob(chunks, { type:"audio/webm" });
    attachAudio(pendingBlob);
  };
}

function attachAudio(blob) {
  $("seedAudio").innerHTML = `<audio controls src="${URL.createObjectURL(blob)}"></audio>`;
}

// ---------- UI ----------
$("saveApi").onclick = () => {
  setApi($("apiUrl").value);
  setStatus("API enregistrée ✅");
};

$("createRoom").onclick = async () => {
  const { roomId } = await api("/room", { method:"POST" });
  $("roomId").value = roomId;
  setStatus("Room créée");
};

$("joinRoom").onclick = async () => {
  const roomId = $("roomId").value.toUpperCase();
  const name = $("name").value || "Joueur";

  const { room } = await api(`/room/${roomId}/join`, {
    method:"POST",
    body: JSON.stringify({ name, playerId })
  });

  currentRoomId = roomId;
  $("game").style.display = "block";
  render(room);
  pollTimer = setInterval(poll, 1500);
};

async function poll() {
  const { room } = await api(`/room/${currentRoomId}`);
  render(room);
}

function render(room) {
  lastRoom = room;
  $("roomLabel").textContent = currentRoomId;
  $("phaseLine").textContent = `Phase : ${room.phase}`;
}

// SEED
$("recSeed").onclick = async () => {
  await startRec($("seedCountdown"));
};

$("sendSeed").onclick = async () => {
  const fd = new FormData();
  fd.append("playerId", playerId);
  fd.append("audio", pendingBlob);
  await fetch(apiBase()+`/room/${currentRoomId}/audio`, { method:"POST", body:fd });
  setStatus("Seed envoyé");
};
