/**
 * Capture engine (hidden window). For every authorized incoming session it
 * captures the selected display, streams it over an encrypted WebRTC peer
 * connection and forwards remote input / clipboard / file requests to the
 * main process, which enforces the session's permissions.
 */
import { sendJson, Reassembler } from '../shared/messaging.js';
import { FileTransferPeer } from '../shared/file-transfer.js';

const api = window.velora;
const sessions = new Map();

const QUALITY = {
  speed: { maxBitrate: 3_000_000, maxFramerate: 30, scaleResolutionDownBy: 1.5, hint: 'motion' },
  balanced: { maxBitrate: 9_000_000, maxFramerate: 30, scaleResolutionDownBy: 1, hint: 'detail' },
  high: { maxBitrate: 20_000_000, maxFramerate: 30, scaleResolutionDownBy: 1, hint: 'detail' },
};

async function captureDisplay(source) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: source.sourceId,
        maxWidth: source.width,
        maxHeight: source.height,
        minFrameRate: 5,
        maxFrameRate: 30,
      },
    },
  });
  return stream;
}

function displaysPayload(sources) {
  return sources.map((s, i) => ({
    id: s.displayId, name: s.primary ? `Display ${i + 1} (primary)` : `Display ${i + 1}`,
    primary: s.primary, width: s.width, height: s.height,
  }));
}

async function applyQuality(s, preset) {
  const q = QUALITY[preset] || QUALITY.balanced;
  s.quality = QUALITY[preset] ? preset : 'balanced';
  if (s.track) s.track.contentHint = q.hint;
  if (!s.sender) return;
  const params = s.sender.getParameters();
  if (!params.encodings || !params.encodings.length) params.encodings = [{}];
  params.encodings[0].maxBitrate = q.maxBitrate;
  params.encodings[0].maxFramerate = q.maxFramerate;
  params.encodings[0].scaleResolutionDownBy = q.scaleResolutionDownBy;
  params.degradationPreference = q.hint === 'detail' ? 'maintain-resolution' : 'balanced';
  try { await s.sender.setParameters(params); } catch (e) { console.warn('setParameters', e); }
}

async function switchDisplay(s, displayId) {
  const sources = await api.invoke('host:sources');
  s.sources = sources;
  const src = sources.find((x) => x.displayId === String(displayId)) || sources.find((x) => x.primary) || sources[0];
  if (!src) throw new Error('No display available');
  const stream = await captureDisplay(src);
  const track = stream.getVideoTracks()[0];
  const old = s.track;
  s.track = track;
  s.stream = stream;
  s.displayId = src.displayId;
  if (s.sender) await s.sender.replaceTrack(track);
  if (old) old.stop();
  await applyQuality(s, s.quality);
  api.send('host:display', s.sid, src.displayId);
  sendInfo(s);
  return src;
}

function sendInfo(s) {
  sendJson(s.control, {
    t: 'info',
    displays: displaysPayload(s.sources || []),
    active: s.displayId,
    permissions: s.permissions,
    hostName: s.hostInfo && s.hostInfo.hostName,
    os: s.hostInfo && s.hostInfo.os,
    resume: s.resume,
  });
}

function hostFs(sid) {
  return {
    list: (dir) => api.invoke('host:fs-list', sid, dir),
    openRead: (p) => api.invoke('host:fs-open-read', sid, p),
    read: (h, len) => api.invoke('host:fs-read', sid, h, len),
    openWrite: (dir, name) => api.invoke('host:fs-open-write', sid, dir, name),
    write: (h, data) => api.invoke('host:fs-write', sid, h, data),
    close: (h, commit) => api.invoke('host:fs-close', sid, h, commit),
  };
}

async function start(cfg) {
  if (sessions.has(cfg.sid)) return;
  const s = {
    sid: cfg.sid, peerId: cfg.peerId, permissions: cfg.permissions, quality: 'balanced',
    pendingIce: [], remoteSet: false, closed: false, reasm: new Reassembler(),
  };
  sessions.set(cfg.sid, s);
  try {
    s.hostInfo = await api.invoke('host:info');
    s.pc = new RTCPeerConnection({ iceServers: cfg.iceServers || [] });
    const pc = s.pc;
    pc.onicecandidate = (e) => {
      if (e.candidate) api.send('host:signal-out', s.sid, { k: 'ice', candidate: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') api.send('host:state', s.sid, 'connected');
      if (st === 'failed') { cleanup(s); api.send('host:state', s.sid, 'failed'); }
      if (st === 'disconnected') {
        clearTimeout(s.discTimer);
        s.discTimer = setTimeout(() => {
          if (pc.connectionState === 'disconnected') { cleanup(s); api.send('host:state', s.sid, 'failed'); }
        }, 8000);
      }
    };

    s.control = pc.createDataChannel('control', { ordered: true });
    s.control.onopen = () => sendInfo(s);
    s.control.onmessage = (e) => onControl(s, e.data);
    s.control.onclose = () => {
      if (!s.closed && !s.stopping) { cleanup(s); api.send('host:state', s.sid, 'closed'); }
    };

    s.filesDc = pc.createDataChannel('files', { ordered: true });
    s.files = new FileTransferPeer(s.filesDc, { role: 'host', fs: hostFs(s.sid) });

    // Capture the primary display first; the viewer may switch later.
    const sources = await api.invoke('host:sources');
    s.sources = sources;
    const src = sources.find((x) => x.primary) || sources[0];
    if (!src) throw new Error('No display to capture');
    s.stream = await captureDisplay(src);
    s.track = s.stream.getVideoTracks()[0];
    s.displayId = src.displayId;
    api.send('host:display', s.sid, src.displayId);
    s.sender = pc.addTrack(s.track, s.stream);
    preferCodecs(pc);
    await applyQuality(s, 'balanced');

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    api.send('host:signal-out', s.sid, { k: 'offer', sdp: pc.localDescription.sdp });
  } catch (e) {
    console.error('session start failed', e);
    cleanup(s);
    api.send('host:end', s.sid, 'host-error');
  }
}

/** Prefer H.264 (hardware encoders), then VP8, keep the rest as fallback. */
function preferCodecs(pc) {
  try {
    const caps = RTCRtpSender.getCapabilities('video');
    if (!caps) return;
    const rank = (c) => (c.mimeType === 'video/H264' ? 0 : c.mimeType === 'video/VP8' ? 1 : 2);
    const codecs = [...caps.codecs].sort((a, b) => rank(a) - rank(b));
    for (const t of pc.getTransceivers()) if (t.sender && t.sender.track && t.setCodecPreferences) t.setCodecPreferences(codecs);
  } catch (e) { console.warn('codec prefs', e); }
}

function onControl(s, raw) {
  const m = s.reasm.push(raw);
  if (!m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'mm': case 'md': case 'mu': case 'mw': case 'kd': case 'ku': case 'kr': case 'combo': case 'type':
      if (s.permissions.control) api.send('host:input', s.sid, m);
      break;
    case 'display':
      switchDisplay(s, m.id).catch((e) => sendJson(s.control, { t: 'notice', level: 'error', text: `Could not switch display: ${e.message}` }));
      break;
    case 'quality':
      applyQuality(s, m.preset);
      break;
    case 'clip':
      if (s.permissions.clipboard) api.send('host:clipboard', s.sid, m.content);
      break;
    case 'ping':
      sendJson(s.control, { t: 'pong', ts: m.ts });
      break;
    default:
  }
}

function cleanup(s) {
  if (s.closed) return;
  s.closed = true;
  clearTimeout(s.discTimer);
  try { s.track && s.track.stop(); } catch { /* ignore */ }
  try { s.pc && s.pc.close(); } catch { /* ignore */ }
  sessions.delete(s.sid);
}

api.on('host:start', (cfg) => start(cfg));

api.on('host:signal', async (sid, data) => {
  const s = sessions.get(sid);
  if (!s || !s.pc) return;
  try {
    if (data.k === 'answer') {
      await s.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      s.remoteSet = true;
      for (const c of s.pendingIce.splice(0)) await s.pc.addIceCandidate(c).catch(() => {});
    } else if (data.k === 'ice' && data.candidate) {
      if (s.remoteSet) await s.pc.addIceCandidate(data.candidate).catch(() => {});
      else s.pendingIce.push(data.candidate);
    }
  } catch (e) {
    console.error('signal error', e);
  }
});

api.on('host:stop', (sid) => {
  const s = sessions.get(sid);
  if (!s) return;
  s.stopping = true;
  sendJson(s.control, { t: 'bye' });
  setTimeout(() => cleanup(s), 150);
});

api.on('host:perm', (sid, permissions, resume) => {
  const s = sessions.get(sid);
  if (!s) return;
  s.permissions = permissions;
  s.resume = resume;
  sendJson(s.control, { t: 'perm', permissions, resume });
});

api.on('host:clipboard-local', (content) => {
  for (const s of sessions.values()) {
    if (s.permissions.clipboard && s.control && s.control.readyState === 'open') sendJson(s.control, { t: 'clip', content });
  }
});

api.on('host:displays-changed', async () => {
  for (const s of sessions.values()) {
    try {
      s.sources = await api.invoke('host:sources');
      if (!s.sources.some((x) => x.displayId === s.displayId)) await switchDisplay(s, null);
      else sendInfo(s);
    } catch { /* ignore */ }
  }
});

// Test hook (main only forwards it when VELORA_TEST is set): simulate a network drop.
api.on('host:debug-drop', (sid) => {
  for (const s of sessions.values()) {
    if (!sid || s.sid === sid) {
      const peerSid = s.sid;
      cleanup(s);
      api.send('host:state', peerSid, 'failed');
    }
  }
});
