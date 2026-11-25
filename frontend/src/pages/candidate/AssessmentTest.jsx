
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";

export function AssessmentTest({ onNavigate }) {
  const [assessmentId, setAssessmentId] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [timeLeft, setTimeLeft] = useState(0);
  const [totalMarks, setTotalMarks] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [cameraStream, setCameraStream] = useState(null);
  const [cameraError, setCameraError] = useState("");
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(false);
  const [consent, setConsent] = useState(false);
  const [proctorReady, setProctorReady] = useState(false);
  const [proctorEvents, setProctorEvents] = useState([]);
  const [faceDetectionSupported, setFaceDetectionSupported] = useState(false);

  const videoRef = useRef(null);
  const cameraStreamRef = useRef(null);
  const recorderRef = useRef(null);
  const recordingQueueRef = useRef(Promise.resolve());
  const proctorSessionRef = useRef(null);
  const eventThrottleRef = useRef({});
  const mountedRef = useRef(true);
  const timerRef = useRef(null);
  const answersRef = useRef({});
  const assessmentIdRef = useRef(null);
  const timeLeftRef = useRef(0);
  const submissionLockRef = useRef(false);
  const answerSaveQueueRef = useRef(Promise.resolve());
  const answerSaveTimersRef = useRef({});

  // The assessment session is not started until camera access and explicit
  // recording consent are confirmed below.
  useEffect(() => {
    const id = sessionStorage.getItem("current_assessment_id");
    if (!id) { onNavigate("assessment-dashboard"); return undefined; }
    assessmentIdRef.current = id;
    setAssessmentId(id);
    setLoading(false);

    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
      try { if (recorderRef.current?.state !== "inactive") recorderRef.current?.stop(); } catch { /* already stopped */ }
      cameraStreamRef.current?.getTracks().forEach(track => track.stop());
    };
    // Load once when the assessment screen opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (videoRef.current && cameraStream) videoRef.current.srcObject = cameraStream;
  }, [cameraStream, proctorReady]);

  async function loadAssessment() {
    const id = assessmentIdRef.current;
    try {
      setLoading(true); setError("");
      const session = await api(`/api/assessment/candidate/assessments/${id}/session`);
      const loadedQuestions = session.questions || [];
      if (!loadedQuestions.length) throw new Error("No questions are available for this assessment.");
      const savedAnswers = Array.isArray(session.answers)
        ? Object.fromEntries(session.answers.map(answer => [answer.question_id, answer.selected_option || answer.answer_text || ""]))
        : session.answers || {};
      const remaining = Math.max(0, Math.floor(Number(session.remaining_seconds) || 0));
      answersRef.current = savedAnswers;
      timeLeftRef.current = remaining;
      setQuestions(loadedQuestions); setAnswers(savedAnswers); setTotalMarks(session.total_marks || 0); setTimeLeft(remaining);
      setProctorReady(true);
      if (remaining <= 0) setTimeout(() => { if (mountedRef.current) submitAttempt(); }, 0);
      else startTimer(remaining);
    } catch (err) { setError(err.message || "Unable to load assessment."); }
    finally { setLoading(false); }
  }

  async function enableCamera() {
    setCameraError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 540 }, facingMode: "user" }, audio: true });
      cameraStreamRef.current = stream; setCameraStream(stream); setCameraEnabled(true); setMicrophoneEnabled(stream.getAudioTracks().some(track => track.readyState === "live"));
    } catch (combinedError) {
      if (["NotAllowedError", "PermissionDeniedError", "NotFoundError", "NotReadableError"].includes(combinedError?.name)) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 540 }, facingMode: "user" }, audio: false });
          cameraStreamRef.current = stream; setCameraStream(stream); setCameraEnabled(true); setMicrophoneEnabled(false);
          setCameraError("Microphone permission or device was unavailable. This session can continue with video proctoring only.");
        } catch (cameraFailure) {
          setCameraError(cameraFailure?.name === "NotAllowedError" ? "Camera access was denied. Allow camera access in your browser settings, then try again." : "Camera could not be started. Check that it is connected and not being used by another app.");
        }
      } else setCameraError("Camera and microphone could not be started. Check browser permissions and device settings.");
    }
  }

  function recordProctorEvent(eventType, details = "") {
    const now = Date.now();
    const previous = eventThrottleRef.current[eventType] || 0;
    if (now - previous < (eventType === "tab_hidden" ? 1500 : 20000)) return;
    eventThrottleRef.current[eventType] = now;
    const localEvent = { event_type: eventType, details, occurred_at: new Date(now).toISOString() };
    setProctorEvents(current => [localEvent, ...current].slice(0, 30));
    const id = assessmentIdRef.current;
    if (id && proctorSessionRef.current) {
      api(`/api/assessment/candidate/assessments/${id}/proctoring/events`, { method: "POST", body: JSON.stringify({ event_type: eventType, details, client_timestamp: localEvent.occurred_at }) }).catch(() => {});
    }
  }

  function queueRecordingChunk(blob) {
    if (!blob?.size || !assessmentIdRef.current) return;
    recordingQueueRef.current = recordingQueueRef.current.then(async () => {
      const form = new FormData();
      form.append("chunk", blob, "assessment-chunk.webm");
      await api(`/api/assessment/candidate/assessments/${assessmentIdRef.current}/proctoring/recording`, { method: "POST", body: form });
    }).catch(error => {
      recordProctorEvent("recording_error", error.message || "A recording segment could not be saved.");
      setCameraError("Recording upload failed. Your assessment can continue, but the session recording may be incomplete.");
    });
  }

  function startRecording(stream) {
    if (recorderRef.current?.state === "recording") return;
    if (!window.MediaRecorder) throw new Error("This browser does not support secure assessment recording. Try a current version of Chrome, Edge, or Firefox.");
    const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp8,opus") ? "video/webm;codecs=vp8,opus" : "video/webm";
    const recorder = new MediaRecorder(stream, { mimeType });
    recorder.ondataavailable = event => queueRecordingChunk(event.data);
    recorder.onerror = () => recordProctorEvent("recording_error", "The browser recording device reported an error.");
    recorder.start(15000);
    recorderRef.current = recorder;
  }

  async function stopRecording() {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      await new Promise(resolve => { recorder.addEventListener("stop", resolve, { once: true }); recorder.stop(); });
    }
    await recordingQueueRef.current;
    if (proctorSessionRef.current) {
      await api(`/api/assessment/candidate/assessments/${assessmentIdRef.current}/proctoring/events`, { method: "POST", body: JSON.stringify({ event_type: "recording_completed", client_timestamp: new Date().toISOString() }) }).catch(() => {});
    }
  }

  async function beginAssessment() {
    if (!consent) { setCameraError("Confirm the camera and recording consent to continue."); return; }
    if (!cameraStreamRef.current || !cameraEnabled) { setCameraError("Enable your camera before starting."); return; }
    setCameraError(""); setLoading(true);
    try {
      const session = await api(`/api/assessment/candidate/assessments/${assessmentIdRef.current}/proctoring/session`, {
        method: "POST",
        body: JSON.stringify({ consent: true, camera_enabled: true, microphone_enabled: microphoneEnabled }),
      });
      proctorSessionRef.current = session.session_id;
      setProctorEvents((session.events || []).slice(-30).reverse());
      if (!microphoneEnabled) recordProctorEvent("microphone_disabled", "Assessment recording is video-only because microphone access was unavailable.");
      startRecording(cameraStreamRef.current);
      await loadAssessment();
    } catch (err) {
      setLoading(false); setCameraError(err.message || "Proctoring could not be started.");
    }
  }

  useEffect(() => {
    if (!proctorReady || !assessmentId) return undefined;
    const onVisibility = () => { if (document.hidden) recordProctorEvent("tab_hidden", "Assessment tab was not visible."); };
    document.addEventListener("visibilitychange", onVisibility);
    const tracks = cameraStreamRef.current?.getTracks() || [];
    tracks.forEach(track => track.addEventListener("ended", () => recordProctorEvent(track.kind === "audio" ? "microphone_disabled" : "camera_disabled", `${track.kind} capture stopped.`)));
    const FaceDetectorApi = window.FaceDetector;
    if (!FaceDetectorApi) {
      setFaceDetectionSupported(false);
      recordProctorEvent("detector_unavailable", "Face counting is unavailable in this browser; camera and tab monitoring remain active.");
      return () => document.removeEventListener("visibilitychange", onVisibility);
    }
    setFaceDetectionSupported(true);
    let cancelled = false; let absentCount = 0; let multipleCount = 0; let awayCount = 0;
    let detector;
    try { detector = new FaceDetectorApi({ fastMode: true, maxDetectedFaces: 3 }); }
    catch {
      setFaceDetectionSupported(false);
      recordProctorEvent("detector_unavailable", "Face detection could not be initialized in this browser; camera and tab monitoring remain active.");
      return () => document.removeEventListener("visibilitychange", onVisibility);
    }
    const timer = window.setInterval(async () => {
      const video = videoRef.current;
      if (cancelled || !video || video.readyState < 2) return;
      try {
        const faces = await detector.detect(video);
        if (!faces.length) { absentCount++; if (absentCount >= 2) recordProctorEvent("face_missing", "No face was detected in consecutive camera checks."); }
        else { absentCount = 0; }
        if (faces.length > 1) { multipleCount++; if (multipleCount >= 1) recordProctorEvent("multiple_faces", `${faces.length} faces were detected in the camera frame.`); } else multipleCount = 0;
        if (faces[0]?.boundingBox && video.videoWidth) {
          const box = faces[0].boundingBox; const center = (box.x + box.width / 2) / video.videoWidth;
          if (center < .2 || center > .8) { awayCount++; if (awayCount >= 3) recordProctorEvent("looking_away", "Face position was repeatedly outside the camera center."); }
          else awayCount = 0;
        }
      } catch { /* Face detector is best-effort; camera monitoring remains active. */ }
    }, 2500);
    return () => { cancelled = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [proctorReady, assessmentId]);

  // Timer
  function startTimer(seconds) {
    if (timerRef.current) {
      clearInterval(timerRef.current);
    }

    timeLeftRef.current = seconds;
    setTimeLeft(seconds);

    timerRef.current = setInterval(() => {
      const remaining = Math.max(0, timeLeftRef.current - 1);

      timeLeftRef.current = remaining;
      setTimeLeft(remaining);

      if (remaining <= 0) {
        clearInterval(timerRef.current);
        timerRef.current = null;
        submitAttempt();
      }
    }, 1000);
  }

  // Format timer
  function formatTime(seconds) {
    const safeSeconds = Math.max(0, seconds);
    const minutes = Math.floor(safeSeconds / 60);
    const remainingSeconds = safeSeconds % 60;

    return `${String(minutes).padStart(2, "0")}:${String(
      remainingSeconds
    ).padStart(2, "0")}`;
  }

  // Select an answer
  function selectOption(optionLabel) {
    if (submitting || submitted || timeLeftRef.current <= 0) return;

    const current = questions[currentIndex];
    const questionId = current?.id || current?._id;

    if (!questionId) return;

    const updatedAnswers = {
      ...answersRef.current,
      [questionId]: optionLabel,
    };

    answersRef.current = updatedAnswers;
    setAnswers(updatedAnswers);
    enqueueAnswerSave(questionId, { selected_option: optionLabel });
  }

  function enqueueAnswerSave(questionId, answer) {
    answerSaveQueueRef.current = answerSaveQueueRef.current
      .then(() => api(`/api/assessment/candidate/assessments/${assessmentIdRef.current}/answer`, {
        method: "POST",
        body: JSON.stringify({ question_id: questionId, ...answer }),
      }))
      .catch((err) => setError(err.message || "Your answer could not be saved yet. It will be included when you submit."));
  }

  function selectTextAnswer(text) {
    if (submitting || submitted || timeLeftRef.current <= 0) return;
    const current = questions[currentIndex];
    const questionId = current?.id || current?._id;
    if (!questionId) return;
    answersRef.current = { ...answersRef.current, [questionId]: text };
    setAnswers(answersRef.current);
    clearTimeout(answerSaveTimersRef.current[questionId]);
    answerSaveTimersRef.current[questionId] = setTimeout(() => {
      enqueueAnswerSave(questionId, { answer_text: text });
      delete answerSaveTimersRef.current[questionId];
    }, 600);
  }

  // Prepare answers for backend
  function getSubmissionPayload() {
    return {
      answers: Object.entries(answersRef.current).map(([questionId, answer]) => ({
        question_id: questionId,
        ...(questions.find((question) => (question.id || question._id) === questionId)?.question_type === "subjective" ? { answer_text: answer } : { selected_option: answer }),
      })),
    };
  }

  // Submit assessment
  async function submitAttempt() {
    const id = assessmentIdRef.current;

    if (!id || submissionLockRef.current || submitted) return;

    submissionLockRef.current = true;
    setSubmitting(true);
    setError("");

    try {
      try { await stopRecording(); } catch (recordingError) { recordProctorEvent("recording_error", recordingError.message || "Recording could not be finalized."); }
      Object.entries(answerSaveTimersRef.current).forEach(([questionId, timer]) => {
        clearTimeout(timer);
        enqueueAnswerSave(questionId, { answer_text: answersRef.current[questionId] || "" });
      });
      answerSaveTimersRef.current = {};
      await answerSaveQueueRef.current;
      await api(
        `/api/assessment/candidate/assessments/${id}/submit`,
        {
          method: "POST",
          body: JSON.stringify(getSubmissionPayload()),
        }
      );

      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }

      sessionStorage.removeItem("current_assessment_id");

      setSubmitted(true);
      setSubmitting(false);

      onNavigate("candidate-assessment-results");
    } catch (err) {
      setError(err.message || "Unable to submit assessment.");
      submissionLockRef.current = false;
      setSubmitting(false);
    }
  }

  // Manual submission
  function submitAssessment() {
    if (submitting || submitted) return;

    const confirmed = window.confirm(
      "Are you sure you want to finish this assessment? You cannot change your answers after submission."
    );

    if (confirmed) {
      submitAttempt();
    }
  }

  // Question navigation
  function goToPrevious() {
    setCurrentIndex((previous) => Math.max(0, previous - 1));
  }

  function goToNext() {
    setCurrentIndex((previous) =>
      Math.min(questions.length - 1, previous + 1)
    );
  }

  // Loading screen
  if (loading) {
    return (
      <section className="dashboard-page assessment-test-page">
        <div className="loading">Loading assessment...</div>
      </section>
    );
  }

  if (!proctorReady) {
    const eventLabel = event => ({ face_missing: "Face not detected", multiple_faces: "Multiple faces", looking_away: "Repeated off-center face", camera_disabled: "Camera stopped", microphone_disabled: "Microphone unavailable", tab_hidden: "Assessment tab hidden", camera_error: "Camera issue", recording_error: "Recording issue", detector_unavailable: "Face detection unavailable" }[event.event_type] || event.event_type);
    return <section className="dashboard-page candidate-form-page">
      <div className="dashboard-panel assessment-proctor-gate">
        <span className="eyebrow">Before you begin</span><h1>Camera check and consent</h1>
        <p className="muted">This assessment uses your camera for a local preview and records the session only after you consent. Proctoring signals are saved for human review; one signal does not automatically determine cheating.</p>
        {(cameraError || error) && <div className="error-box" role="alert">{cameraError || error}</div>}
        <div className="assessment-proctor-grid">
          <div>
            <video ref={videoRef} className="assessment-camera-preview" autoPlay muted playsInline aria-label="Camera preview"/>
            <div className="assessment-proctor-status"><span>{cameraEnabled ? "Camera ready" : "Camera not enabled"}</span><span>{microphoneEnabled ? "Microphone ready" : "Video-only if microphone unavailable"}</span><span>{faceDetectionSupported ? "Face checks available" : "Face checks depend on browser support"}</span></div>
            <button type="button" className="secondary-button" onClick={enableCamera}>{cameraEnabled ? "Retry camera and microphone" : "Enable camera and microphone"}</button>
          </div>
          <div className="assessment-proctor-notice"><h2>Recording and monitoring</h2><ul><li>Camera and microphone are requested before the timer starts.</li><li>Video is uploaded to private server file storage in short segments.</li><li>Camera interruptions, tab changes, and supported face checks are timestamped.</li><li>Only the recruiter who assigned this assessment and authorized admins can review the report or recording.</li></ul><p>Leave this page if you do not want to be recorded. Contact the recruiter to discuss an accommodation.</p></div>
        </div>
        <label className="assessment-proctor-consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)}/>I consent to camera/microphone monitoring and recording for this assessment, and understand that flagged events require human review.</label>
        <button className="primary-button" disabled={!cameraEnabled || !consent} onClick={beginAssessment}>Consent and start assessment</button>
        <button className="text-button" onClick={() => { sessionStorage.removeItem("current_assessment_id"); onNavigate("assessment-dashboard"); }}>Cancel and return</button>
        {!!proctorEvents.length && <div className="assessment-proctor-notice"><h2>Recent proctoring events</h2><ul className="assessment-proctor-events">{proctorEvents.map((event, index) => <li key={`${event.event_type}-${index}`}>{new Date(event.occurred_at || event.client_timestamp || Date.now()).toLocaleTimeString()} · {eventLabel(event)}{event.details ? ` — ${event.details}` : ""}</li>)}</ul></div>}
      </div>
    </section>;
  }

  // Error screen
  if (error && questions.length === 0) {
    return (
      <section className="dashboard-page assessment-test-page">
        <div className="error-box">{error}</div>

        <button
          className="secondary-button"
          onClick={() => onNavigate("assessment-dashboard")}
        >
          Back to Dashboard
        </button>
      </section>
    );
  }

  // Submitted screen
  if (submitted) {
    return (
      <section className="dashboard-page candidate-form-page">
        <div className="success-box">
          Assessment submitted successfully. Your result will be evaluated.
        </div>

        <button
          className="primary-button"
          onClick={() => onNavigate("candidate-assessment-results")}
        >
          View Results
        </button>
      </section>
    );
  }

  const current = questions[currentIndex];

  const questionId = current?.id || current?._id;
  const isFirst = currentIndex === 0;
  const isLast = currentIndex === questions.length - 1;
  const timeExpired = timeLeft <= 0;

  const answeredCount = Object.keys(answers).filter((id) =>
    questions.some((question) => (question.id || question._id) === id)
  ).length;

  return (
    <section className="dashboard-page candidate-form-page assessment-test-page">

      <div className="assessment-live-proctor"><video ref={videoRef} autoPlay muted playsInline aria-label="Live camera preview"/><div><strong>Proctoring active</strong><p>{faceDetectionSupported ? "Camera and face-position checks are active." : "Camera and tab-switch checks are active; face detection is not supported by this browser."}</p><p>{proctorEvents.length} event{proctorEvents.length === 1 ? "" : "s"} logged · Human review required for flags</p></div></div>
      {proctorEvents.length > 0 && <div className="assessment-proctor-notice" role="status"><strong>Proctoring notice:</strong> {proctorEvents[0].event_type.replaceAll("_", " ")} logged at {new Date(proctorEvents[0].occurred_at || proctorEvents[0].client_timestamp).toLocaleTimeString()}. This is a review flag, not an automatic decision.</div>}

      {/* Assessment header */}
      <div className="assessment-header">

        <div className="assessment-heading">
          <span className="assessment-question-number">
            Question {currentIndex + 1}
          </span>

          <p className="assessment-question-text">
            {current?.question_text}
          </p>
        </div>

        <div className="assessment-timer-area">
          <strong className={timeExpired ? "expired" : ""}>
            Time Left: {formatTime(timeLeft)}
          </strong>

          <span>
            Question {currentIndex + 1} of {questions.length}
          </span>
        </div>

      </div>

      {error && (
        <div className="error-box assessment-error">
          {error}
        </div>
      )}

      {/* Answer options */}
      <div className="assessment-question-card">
        <div className="assessment-options-list">

          {current?.question_type === "subjective" ? (
            <label className="assessment-subjective-answer">Your answer
              <textarea rows={8} value={answers[questionId] || ""} disabled={submitting || timeExpired} onChange={(event) => selectTextAnswer(event.target.value)} placeholder="Write your response" />
            </label>
          ) : current?.options?.map((option, index) => {
            const letter = String(
              option.label || "ABCD"[index]
            )
              .trim()
              .replace(/[).]$/, "");

            const isSelected = answers[questionId] === letter;

            return (
              <label
                key={letter}
                className={`assessment-choice ${
                  isSelected ? "is-selected" : ""
                }`}
              >
                <span className="assessment-choice-label">
                  {letter}) {option.text}
                </span>

                <input
                  type="radio"
                  name={`question-${questionId}`}
                  value={letter}
                  checked={isSelected}
                  disabled={submitting || timeExpired}
                  onChange={() => selectOption(letter)}
                />
              </label>
            );
          })}

        </div>
      </div>

      {/* Navigation */}
      <div className="assessment-navigation">

        <button
          type="button"
          className="assessment-nav-button"
          disabled={isFirst || submitting}
          onClick={goToPrevious}
        >
          ← Previous
        </button>

        <span className="assessment-answered-count">
          {answeredCount} / {questions.length} Answered
        </span>

        <button
          type="button"
          className="assessment-nav-button"
          disabled={isLast || submitting || timeExpired}
          onClick={goToNext}
        >
          Next →
        </button>

        <button
          type="button"
          className="assessment-finish-button"
          disabled={submitting}
          onClick={submitAssessment}
        >
          {submitting ? "Submitting..." : "Finish"}
        </button>

      </div>

      {/* Footer */}
      <div className="assessment-footer">
        <p>
          Total Marks: {totalMarks}
        </p>

        <p>
          Select one answer for each question. You can review your answers before finishing.
        </p>

      </div>

    </section>
  );
}
