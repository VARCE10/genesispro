/**
 * WebRTC Player via WebView — uses OvenMediaEngine's WebRTC signaling.
 * Works in Expo Go without native modules.
 * Provides sub-second latency vs 6-15s with HLS.
 */
import React, { useRef, useCallback, useEffect, useMemo } from 'react';
import { View, StyleSheet } from 'react-native';
import { WebView } from 'react-native-webview';

interface WebRTCPlayerProps {
  signalingUrl: string;
  streamName: string;
  maxHeight?: number;
  onReady?: () => void;
  onError?: () => void;
  onAudioState?: (muted: boolean) => void;
  muted?: boolean;
  style?: object;
}

export default function WebRTCPlayer({
  signalingUrl,
  streamName,
  maxHeight,
  onReady,
  onError,
  onAudioState,
  muted,
  style,
}: WebRTCPlayerProps) {
  const webViewRef = useRef<WebView>(null);
  const initialStreamName = useRef(streamName);
  const currentStreamName = useRef(streamName);

  const handleMessage = useCallback((event: any) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (data.type === 'ready') onReady?.();
      if (data.type === 'error') onError?.();
      if (data.type === 'audioState') onAudioState?.(data.muted);
    } catch {}
  }, [onReady, onError, onAudioState]);

  // Forward mute state changes from parent to WebView
  useEffect(() => {
    if (muted !== undefined && webViewRef.current) {
      webViewRef.current.postMessage(JSON.stringify({ command: 'setMuted', muted }));
    }
  }, [muted]);

  // Seamless camera switch: send reconnect command instead of re-rendering HTML
  useEffect(() => {
    if (streamName !== currentStreamName.current && webViewRef.current) {
      currentStreamName.current = streamName;
      webViewRef.current.postMessage(JSON.stringify({ command: 'reconnect', streamName }));
    }
  }, [streamName]);

  // Inline HTML — memoized so WebView doesn't reload on streamName prop changes.
  // Camera switches are handled via postMessage 'reconnect' command instead.
  const html = useMemo(() => `
<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5,user-scalable=yes">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: #000; overflow: hidden; width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; touch-action: none; }
    #video-container { width: 100%; height: 100%; transform-origin: center center; }
    video { width: 100%; height: 100%; object-fit: contain; background: #000; }
    .connecting { position: absolute; top: 50%; left: 50%; transform: translate(-50%,-50%);
      color: #fff; font-family: sans-serif; font-size: 14px; }
    #unmute-overlay {
      display: none;
      position: absolute;
      bottom: 60px;
      left: 50%;
      transform: translateX(-50%);
      background: rgba(0, 0, 0, 0.75);
      color: #fff;
      font-family: sans-serif;
      font-size: 14px;
      font-weight: 600;
      padding: 10px 20px;
      border-radius: 24px;
      cursor: pointer;
      z-index: 10;
      border: 1px solid rgba(255,255,255,0.3);
      animation: pulse-unmute 1.5s ease-in-out infinite;
    }
    @keyframes pulse-unmute {
      0%, 100% { opacity: 0.85; }
      50% { opacity: 1; }
    }
  </style>
</head>
<body>
  <div id="video-container"><video id="player" autoplay playsinline muted></video></div>
  <audio id="audio-player" autoplay></audio>
  <div class="connecting" id="status">Conectando WebRTC...</div>
  <div id="unmute-overlay">🔊 Toca para activar sonido</div>
  <script>
    const SIGNALING_URL = '${signalingUrl}';
    let STREAM_NAME = '${initialStreamName.current}';
    const video = document.getElementById('player');
    const audioPlayer = document.getElementById('audio-player');
    const status = document.getElementById('status');
    const unmuteOverlay = document.getElementById('unmute-overlay');

    let pc = null;
    let ws = null;
    let retryCount = 0;
    const MAX_RETRIES = 30;

    function sendToApp(type, data) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type, ...data }));
    }

    // Force real-time playback — skip ahead if video falls behind live edge
    var liveSync = null;
    var lastTime = 0;
    var freezeCount = 0;
    function startLiveSync() {
      if (liveSync) clearInterval(liveSync);
      lastTime = 0;
      freezeCount = 0;
      liveSync = setInterval(function() {
        if (!video.paused && video.buffered.length > 0) {
          var end = video.buffered.end(video.buffered.length - 1);
          var lag = end - video.currentTime;
          // If more than 0.3s behind live edge, jump forward
          if (lag > 0.3) {
            video.currentTime = end - 0.02;
          }
        }
        // Freeze watchdog: detect stalled video on Starlink/unstable networks
        var curTime = video.currentTime;
        if (curTime > 0 && curTime === lastTime && !video.paused) {
          freezeCount++;
          // 4 checks x 500ms = 2s frozen → force reconnect
          if (freezeCount >= 4) {
            freezeCount = 0;
            status.textContent = 'Video congelado, reconectando...';
            status.style.display = 'block';
            cleanup();
            retryCount = 0;
            setTimeout(connect, 500);
          }
        } else {
          freezeCount = 0;
        }
        lastTime = curTime;
      }, 500);
    }

    function connect() {
      try {
        // WebSocket to OME signaling
        let wsUrl = SIGNALING_URL;
        if (!wsUrl.includes('/live/')) {
          wsUrl = wsUrl.replace(/\\/$/, '') + '/live/' + STREAM_NAME;
        }
        wsUrl += '?direction=recv&transport=tcp';
        ws = new WebSocket(wsUrl);

        var wsTimeout = setTimeout(function() {
          if (!ws || ws.readyState !== WebSocket.OPEN) {
            retry();
          }
        }, 8000);

        ws.onopen = function() {
          clearTimeout(wsTimeout);
          ws.send(JSON.stringify({ command: 'request_offer' }));
        };

        ws.onmessage = async function(event) {
          var msg = JSON.parse(event.data);

          if (msg.command === 'offer') {
            var omeSessionId = msg.id;
            var omePeerId = msg.peer_id;

            pc = new RTCPeerConnection({
              iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
            });

            var liveStream = new MediaStream();
            video.srcObject = liveStream;

            pc.ontrack = function(e) {
              liveStream.addTrack(e.track);

              if (e.track.kind === 'video') {
                status.style.display = 'none';
                video.play().catch(function(){});
                startLiveSync();
                sendToApp('ready');
              } else if (e.track.kind === 'audio') {
                video.muted = false;
                video.play().then(function() {
                  unmuteOverlay.style.display = 'none';
                  sendToApp('audioState', { muted: false });
                }).catch(function() {
                  video.muted = true;
                  unmuteOverlay.style.display = 'block';
                  sendToApp('audioState', { muted: true });
                });
              }
            };

            pc.onicecandidate = function(e) {
              if (e.candidate && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({
                  command: 'candidate',
                  id: omeSessionId,
                  peer_id: omePeerId,
                  candidates: [e.candidate]
                }));
              }
            };

            pc.onconnectionstatechange = function() {
              if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
                cleanup();
                retry();
              }
            };

            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));

            if (msg.candidates) {
              for (var c of msg.candidates) {
                try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {}
              }
            }

            var answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);

            ws.send(JSON.stringify({
              command: 'answer',
              id: omeSessionId,
              peer_id: omePeerId,
              sdp: pc.localDescription
            }));

          } else if (msg.command === 'candidate' && pc) {
            if (msg.candidates) {
              for (var c of msg.candidates) {
                try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch (e) {}
              }
            }
          } else if (msg.command === 'error') {
            sendToApp('error', { message: msg.message || 'OME error' });
            retry();
          }
        };

        ws.onerror = function() { retry(); };
        ws.onclose = function() {
          // Si el PC no está conectado, reintentar inmediatamente
          if (!pc || (pc.connectionState !== 'connected' && pc.connectionState !== 'connecting')) {
            retry();
          } else {
            // PC conectado pero WS murió — el stream morirá pronto
            setTimeout(function() {
              if (pc && pc.connectionState === 'connected') {
                cleanup();
                retry();
              }
            }, 3000);
          }
        };

      } catch (err) {
        sendToApp('error', { message: err.message });
        retry();
      }
    }

    function cleanup() {
      if (liveSync) { clearInterval(liveSync); liveSync = null; }
      if (pc) { try { pc.onconnectionstatechange = null; pc.ontrack = null; pc.onicecandidate = null; pc.close(); } catch {} pc = null; }
      if (ws) { try { ws.onclose = null; ws.onerror = null; ws.onmessage = null; ws.close(); } catch {} ws = null; }
    }

    var retryTimer = null;
    function retry() {
      cleanup();
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      retryCount++;
      if (retryCount <= MAX_RETRIES) {
        status.textContent = 'Reconectando... (' + retryCount + ')';
        status.style.display = 'block';
        retryTimer = setTimeout(connect, 2000);
      } else {
        // Reset y seguir intentando — las cámaras EZVIZ se reconectan cada ~55s
        retryCount = 0;
        status.textContent = 'Esperando señal...';
        status.style.display = 'block';
        retryTimer = setTimeout(connect, 3000);
      }
    }

    // Unmute handler — satisfies autoplay policy via user gesture
    function tryUnmute() {
      video.muted = false;
      video.play().then(function() {
        unmuteOverlay.style.display = 'none';
        sendToApp('audioState', { muted: false });
      }).catch(function() {});
      // Also try AudioContext resume to unlock audio on Android
      try {
        var ctx = new (window.AudioContext || window.webkitAudioContext)();
        ctx.resume();
      } catch(e) {}
    }

    unmuteOverlay.addEventListener('touchstart', tryUnmute, { once: false });
    document.addEventListener('touchstart', function() {
      if (video.muted) tryUnmute();
    }, { once: true });

    // Listen for commands from React Native
    window.addEventListener('message', function(event) {
      try {
        var msg = JSON.parse(event.data);
        if (msg.command === 'setMuted') {
          video.muted = msg.muted;
          unmuteOverlay.style.display = msg.muted ? 'block' : 'none';
        } else if (msg.command === 'reconnect' && msg.streamName) {
          // Seamless camera switch — reconnect to new stream without page reload
          STREAM_NAME = msg.streamName;
          retryCount = 0;
          status.textContent = 'Cambiando camara...';
          status.style.display = 'block';
          cleanup();
          connect();
        }
      } catch {}
    });

    connect();

    // Pinch-to-zoom on video
    const container = document.getElementById('video-container');
    let currentScale = 1;
    let startDist = 0;
    let translateX = 0, translateY = 0;
    let startX = 0, startY = 0;
    let isPinching = false;

    function getDistance(t1, t2) {
      return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
    }

    document.addEventListener('touchstart', function(e) {
      if (e.touches.length === 2) {
        isPinching = true;
        startDist = getDistance(e.touches[0], e.touches[1]);
      } else if (e.touches.length === 1 && currentScale > 1) {
        startX = e.touches[0].clientX - translateX;
        startY = e.touches[0].clientY - translateY;
      }
    }, { passive: true });

    document.addEventListener('touchmove', function(e) {
      if (e.touches.length === 2 && isPinching) {
        e.preventDefault();
        const dist = getDistance(e.touches[0], e.touches[1]);
        const scale = Math.min(5, Math.max(1, currentScale * (dist / startDist)));
        container.style.transform = 'scale(' + scale + ') translate(' + translateX + 'px,' + translateY + 'px)';
        currentScale = scale;
        startDist = dist;
        if (scale <= 1) { translateX = 0; translateY = 0; }
      } else if (e.touches.length === 1 && currentScale > 1) {
        translateX = e.touches[0].clientX - startX;
        translateY = e.touches[0].clientY - startY;
        container.style.transform = 'scale(' + currentScale + ') translate(' + translateX + 'px,' + translateY + 'px)';
      }
    }, { passive: false });

    document.addEventListener('touchend', function(e) {
      if (e.touches.length < 2) isPinching = false;
      if (currentScale <= 1.05) {
        currentScale = 1; translateX = 0; translateY = 0;
        container.style.transform = 'scale(1)';
      }
    }, { passive: true });

    // Double-tap to reset zoom
    let lastTap = 0;
    document.addEventListener('touchend', function(e) {
      if (e.touches.length > 0) return;
      const now = Date.now();
      if (now - lastTap < 300) {
        currentScale = 1; translateX = 0; translateY = 0;
        container.style.transform = 'scale(1)';
      }
      lastTap = now;
    }, { passive: true });
  </script>
</body>
</html>`, [signalingUrl]);

  return (
    <View style={[styles.container, style]}>
      <WebView
        ref={webViewRef}
        source={{ html }}
        style={styles.webview}
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback
        allowsProtectedMedia
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
        mixedContentMode="always"
        androidLayerType="none"
        onMessage={handleMessage}
        scrollEnabled={false}
        nestedScrollEnabled={true}
        bounces={false}
        overScrollMode="never"
        scalesPageToFit={false}
        originWhitelist={['*']}
        allowsFullscreenVideo
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: '#000',
    borderRadius: 12,
    overflow: 'hidden',
  },
  webview: {
    flex: 1,
    backgroundColor: '#000',
  },
});
