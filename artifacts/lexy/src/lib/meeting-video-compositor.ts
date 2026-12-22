/** Draws the shared meeting picture with the recorder's camera in the corner. */
const WIDTH = 960;
const HEIGHT = 540;
const FRAME_MS = 200;

export function composeMeetingVideo(screen: MediaStreamTrack, camera?: MediaStreamTrack) {
  const canvas = Object.assign(document.createElement("canvas"), { width: WIDTH, height: HEIGHT });
  const paint = canvas.getContext("2d")!;
  const player = (track: MediaStreamTrack) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    void video.play().catch(() => {});
    return video;
  };
  const screenVideo = player(screen);
  const cameraVideo = camera ? player(camera) : undefined;

  const draw = () => {
    paint.fillStyle = "#000";
    paint.fillRect(0, 0, WIDTH, HEIGHT);
    const { videoWidth: w, videoHeight: h } = screenVideo;
    if (w && h) {
      const scale = Math.min(WIDTH / w, HEIGHT / h);
      paint.drawImage(
        screenVideo,
        (WIDTH - w * scale) / 2,
        (HEIGHT - h * scale) / 2,
        w * scale,
        h * scale,
      );
    }
    if (cameraVideo?.videoWidth && camera?.readyState === "live") {
      const width = 280;
      const height = (width * cameraVideo.videoHeight) / cameraVideo.videoWidth;
      paint.drawImage(cameraVideo, WIDTH - width - 12, HEIGHT - height - 12, width, height);
    }
  };
  draw();

  // The Lexy tab is usually hidden behind the meeting, where page timers slow to
  // once a second. A worker's timer keeps the frame rate.
  const url = URL.createObjectURL(
    new Blob([`setInterval(() => postMessage(0), ${FRAME_MS})`], { type: "text/javascript" }),
  );
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    worker = new Worker(url);
    worker.onmessage = draw;
    // A blocked worker can report asynchronously rather than throw.
    worker.onerror = () => {
      timer ??= setInterval(draw, FRAME_MS);
    };
  } catch {
    timer = setInterval(draw, FRAME_MS);
  }

  const stream = canvas.captureStream(1000 / FRAME_MS);
  return {
    stream,
    stop() {
      worker?.terminate();
      clearInterval(timer);
      URL.revokeObjectURL(url);
      stream.getTracks().forEach((track) => track.stop());
      screenVideo.srcObject = null;
      if (cameraVideo) cameraVideo.srcObject = null;
    },
  };
}
