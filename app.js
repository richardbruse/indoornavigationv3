const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d", { willReadFrequently: true });

const statusBadge = document.getElementById("status-badge");
const elDetectorStatus = document.getElementById("detector-status");
const elLocation = document.getElementById("detected-location");
const elDistance = document.getElementById("detected-distance");
const elId = document.getElementById("detected-id");

const btnStart = document.getElementById("btn-start");
const btnRepeat = document.getElementById("btn-repeat");

const inputTagSize = document.getElementById("tag-size-cm");
const inputFov = document.getElementById("fov-deg");
const inputCooldown = document.getElementById("cooldown-sec");

let tagLocations = {
  "0": { name: "Haupteingang Foyer", hint: "Geradeaus geht es zum Empfang." },
  "1": { name: "Aufzug und Treppenhaus Nord", hint: "Links befinden sich die barrierefreien Toiletten." },
  "2": { name: "Konferenzraum Panorama", hint: "Eingang auf der rechten Seite." },
  "3": { name: "Cafeteria und Aufenthaltsbereich", hint: "Sitzplätze befinden sich im hinteren Bereich." },
  "4": { name: "Sekretariat und Information", hint: "Schalter direkt voraus." },
  "5": { name: "Notausgang West", hint: "Fluchtweg freihalten." }
};

let isRunning = false;
let lastSpokenTagId = null;
let lastSpokenTime = 0;
let lastAnnouncement = "";

fetch("tags.json")
  .then((res) => (res.ok ? res.json() : null))
  .then((data) => {
    if (data) tagLocations = data;
  })
  .catch(() => {});

function speak(text, force = false) {
  if (!("speechSynthesis" in window)) return;
  if (force) {
    window.speechSynthesis.cancel();
  } else if (window.speechSynthesis.speaking) {
    return;
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "de-DE";
  utterance.rate = 1.05;
  utterance.pitch = 1.0;
  window.speechSynthesis.speak(utterance);

  lastAnnouncement = text;
  btnRepeat.disabled = false;
}

function formatDistanceGerman(meters) {
  if (meters < 1.0) {
    const cm = Math.round((meters * 100) / 5) * 5;
    return `circa ${cm} Zentimeter`;
  }
  const rounded = Math.round(meters * 10) / 10;
  const formatted = rounded.toFixed(1).replace(".", ",");
  return `circa ${formatted} Meter`;
}

function estimateDistanceMeters(corners, frameWidth) {
  let perimeter = 0;
  for (let i = 0; i < 4; i++) {
    const p1 = corners[i];
    const p2 = corners[(i + 1) % 4];
    perimeter += Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }
  const avgSidePx = perimeter / 4.0;
  if (avgSidePx <= 0) return null;

  const tagSizeMeters = (parseFloat(inputTagSize.value) || 10.0) / 100.0;
  const fovRad = ((parseFloat(inputFov.value) || 65) * Math.PI) / 180.0;
  const focalLengthPx = frameWidth / (2.0 * Math.tan(fovRad / 2.0));

  return (tagSizeMeters * focalLengthPx) / avgSidePx;
}

async function initCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Kamerazugriff wird vom Browser nicht unterstützt (HTTPS erforderlich).");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: { ideal: "environment" },
      width: { ideal: 640 },
      height: { ideal: 480 }
    },
    audio: false
  });
  video.srcObject = stream;
  await new Promise((resolve) => {
    video.onloadedmetadata = () => {
      video.play();
      resolve();
    };
  });
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
}

function processFrame() {
  if (!isRunning) return;

  if (video.readyState >= 2) {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const gray = new Uint8Array(canvas.width * canvas.height);
    const data = imgData.data;

    for (let i = 0, j = 0; i < data.length; i += 4, j++) {
      gray[j] = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    }

    const detections = window.PureAprilTagDetector.detect(gray, canvas.width, canvas.height);

    if (detections && detections.length > 0) {
      detections.sort((a, b) => {
        const sizeA = Math.hypot(a.corners[1].x - a.corners[0].x, a.corners[1].y - a.corners[0].y);
        const sizeB = Math.hypot(b.corners[1].x - b.corners[0].x, b.corners[1].y - b.corners[0].y);
        return sizeB - sizeA;
      });

      const best = detections[0];
      const tagId = String(best.id);
      const distanceMeters = estimateDistanceMeters(best.corners, canvas.width);

      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = 4;
      ctx.beginPath();
      best.corners.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.closePath();
      ctx.stroke();

      ctx.fillStyle = "#22c55e";
      ctx.font = "bold 18px sans-serif";
      ctx.fillText(`ID ${tagId}`, best.corners[0].x, Math.max(22, best.corners[0].y - 8));

      const placeInfo = tagLocations[tagId] || {
        name: `Unbekannter Ort Nummer ${tagId}`,
        hint: ""
      };

      const spokenDist = distanceMeters ? formatDistanceGerman(distanceMeters) : "unbekannte Entfernung";
      elLocation.textContent = placeInfo.name;
      elDistance.textContent = distanceMeters ? `${distanceMeters.toFixed(2).replace(".", ",")} m` : "–";
      elId.textContent = `ID ${tagId}`;
      statusBadge.textContent = `Tag ${tagId} erkannt`;

      const now = Date.now();
      const cooldownMs = (parseFloat(inputCooldown.value) || 5) * 1000;

      if (tagId !== lastSpokenTagId || now - lastSpokenTime > cooldownMs) {
        const message = `${placeInfo.name}, Entfernung ${spokenDist}. ${placeInfo.hint}`.trim();
        speak(message, tagId !== lastSpokenTagId);
        lastSpokenTagId = tagId;
        lastSpokenTime = now;
      }
    } else {
      statusBadge.textContent = "Suche nach 10×10 cm AprilTags…";
    }
  }

  requestAnimationFrame(processFrame);
}

btnStart.addEventListener("click", async () => {
  try {
    btnStart.disabled = true;
    statusBadge.textContent = "Starte Kamera…";
    elDetectorStatus.textContent = "Kamera wird geöffnet…";
    speak("Indoor Navigation Version 3 gestartet.", true);

    await initCamera();

    isRunning = true;
    elDetectorStatus.textContent = "Aktiv (Pure-JS tag36h11)";
    statusBadge.textContent = "Suche nach 10×10 cm AprilTags…";
    processFrame();
  } catch (err) {
    statusBadge.textContent = "Kamerafehler: " + err.message;
    elDetectorStatus.textContent = "Fehler: " + err.message;
    btnStart.disabled = false;
  }
});

btnRepeat.addEventListener("click", () => {
  if (lastAnnouncement) {
    speak(lastAnnouncement, true);
  }
});
