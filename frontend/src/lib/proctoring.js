let cachedModelPromise = null;
let tfRuntime = null;
let cocoSsdRuntime = null;

export async function loadObjectDetector() {
  if (cachedModelPromise) return cachedModelPromise;
  cachedModelPromise = (async () => {
    [tfRuntime, cocoSsdRuntime] = await Promise.all([
      import("@tensorflow/tfjs"),
      import("@tensorflow-models/coco-ssd"),
    ]);
    await tfRuntime.ready();
    if (!tfRuntime.getBackend()) {
      const webglAvailable = await tfRuntime.setBackend("webgl");
      if (!webglAvailable) await tfRuntime.setBackend("cpu");
      await tfRuntime.ready();
    }
    const baseUrl = import.meta.env.BASE_URL || "/";
    const modelUrl = `${baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`}models/coco-ssd/model.json`;
    return cocoSsdRuntime.load({ modelUrl });
  })().catch((err) => {
    cachedModelPromise = null;
    throw err;
  });
  return cachedModelPromise;
}

export async function analyzeVideoFrame(model, videoEl) {
  if (!model || !videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return [];
  }
  const predictions = await model.detect(videoEl);
  const events = [];
  const people = predictions.filter((p) => p.class === "person" && p.score >= 0.35);
  if (people.length > 1) {
    const topScore = Math.max(...people.map((p) => p.score));
    events.push({
      event_type: "multiple_people",
      label: `Additional person detected in camera (${people.length} people visible)`,
      confidence: topScore,
    });
  }
  if (people.length === 0) {
    events.push({
      event_type: "candidate_not_visible",
      label: "Candidate is not clearly visible; the camera may be obscured, out of focus, or pointed away",
      confidence: 1,
      confirmationFrames: 6,
    });
  } else {
    // Internal recovery signal: two clear person detections end a sustained
    // not-visible episode without creating a separate recruiter log.
    events.push({ event_type: "candidate_visible" });
  }

  // COCO-SSD includes cell phones and laptops; retain tablet support for
  // detectors that expose a dedicated tablet class. Return both categories
  // when they appear in the same frame instead of prioritizing people.
  const deviceNames = { "cell phone": "Mobile phone or tablet", tablet: "Tablet", laptop: "Laptop", remote: "Electronic device" };
  const devices = predictions.filter((p) => {
    const threshold = p.class === "cell phone" ? 0.45 : p.class === "tablet" ? 0.45 : 0.65;
    return Object.hasOwn(deviceNames, p.class) && p.score >= threshold;
  });
  if (devices.length) {
    const labels = [...new Set(devices.map((device) => deviceNames[device.class]))];
    events.push({
      event_type: "electronic_device",
      label: `${labels.join(", ")} detected in camera`,
      confidence: Math.max(...devices.map((device) => device.score)),
    });
  }

  return events;
}

// Track one continuous episode per event category. A category can be logged
// again only after it has been absent for the configured quiet period.
export function updateDetectionEpisodes(episodes, hits, now, quietPeriodMs = 6000) {
  const recoveredVisibility = hits.some((hit) => hit.event_type === "candidate_visible");
  if (recoveredVisibility) {
    const recovery = episodes.__candidate_visibility_recovery || { count: 0 };
    recovery.count += 1;
    episodes.__candidate_visibility_recovery = recovery;
    if (recovery.count >= 2) {
      delete episodes.candidate_not_visible;
      delete episodes.__candidate_visibility_recovery;
    }
  } else {
    delete episodes.__candidate_visibility_recovery;
  }
  const proctoringHits = hits.filter((hit) => hit.event_type !== "candidate_visible");
  const currentTypes = new Set(proctoringHits.map((hit) => hit.event_type));
  for (const [type, episode] of Object.entries(episodes)) {
    if (!currentTypes.has(type) && now - episode.lastSeenAt >= quietPeriodMs) delete episodes[type];
  }

  const ready = [];
  for (const hit of proctoringHits) {
    let episode = episodes[hit.event_type];
    if (episode && now - episode.lastSeenAt >= quietPeriodMs) {
      delete episodes[hit.event_type];
      episode = null;
    }
    if (!episode) {
      episode = episodes[hit.event_type] = { type: hit.event_type, count: 0, lastSeenAt: 0, reported: false, hit };
    }
    episode.count += 1;
    episode.lastSeenAt = now;
    episode.hit = hit;
    if (episode.count >= (hit.confirmationFrames || 2) && !episode.reported) ready.push(episode);
  }
  return ready;
}
