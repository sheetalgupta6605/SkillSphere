import { useEffect, useRef, useState } from "react";
import { API_URL, api } from "../../lib/api";
import { analyzeVideoFrame, loadObjectDetector, updateDetectionEpisodes } from "../../lib/proctoring";
import { LANGUAGE_STARTERS, SUPPORTED_LANGUAGES } from "../../lib/codingProblems";
import { MonacoCodeEditor } from "../../components/MonacoCodeEditor";
import { LivePreviewFrame } from "../../components/LivePreviewFrame";
import { StatusMessage } from "../../components/ui";

const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function wsBaseUrl() {
  return API_URL.replace(/^http/i, "ws");
}

function normalizeSharedQuestions(value) {
  const entries = Array.isArray(value) ? value : value ? [value] : [];
  const seen = new Set();
  return entries.flatMap((entry) => Array.isArray(entry?.questions) ? entry.questions : [entry])
    .filter((question) => {
      if (!question || typeof question.description !== "string") return false;
      const key = question.id || `${question.title || ""}|${question.description}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function waitForOpenSocket(socket, timeoutMs = 2500) {
  if (socket?.readyState === WebSocket.OPEN) return Promise.resolve(true);
  if (!socket || socket.readyState !== WebSocket.CONNECTING) return Promise.resolve(false);
  return new Promise((resolve) => {
    const finish = (isOpen) => {
      window.clearTimeout(timer);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("error", onClose);
      socket.removeEventListener("close", onClose);
      resolve(isOpen);
    };
    const onOpen = () => finish(true);
    const onClose = () => finish(false);
    const timer = window.setTimeout(() => finish(socket.readyState === WebSocket.OPEN), timeoutMs);
    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onClose, { once: true });
    socket.addEventListener("close", onClose, { once: true });
  });
}

function questionsFromRoom(roomData) {
  const savedQuestions = normalizeSharedQuestions(roomData?.shared_questions);
  if (savedQuestions.length) return savedQuestions;
  const problem = roomData?.shared_problem;
  return normalizeSharedQuestions(problem?.questions?.length ? problem.questions : (problem ? [problem] : []));
}

function codeInputPrompts(language, source) {
  const lang = String(language || "").toLowerCase();
  const code = String(source || "");
  if (["html", "css", "react"].includes(lang)) return [];
  if (lang === "python") return [...code.matchAll(/\binput\s*\(\s*(?:(["'])(.*?)\1\s*)?\)/g)].map((match) => (match[2] || "").trim());
  if (lang === "c") {
    const formats = [...code.matchAll(/\bscanf\s*\(\s*(["'])(.*?)\1/g)].map((match) => match[2]);
    const prompts = [...code.matchAll(/\bprintf\s*\(\s*(["'])(.*?)\1/g)].map((match) => match[2]);
    const count = formats.reduce((total, format) => total + (format.match(/%(?!%)[-+ #0]*\d*(?:\.\d+)?[hlLzjt]*[diuoxXfFeEgGaAcspn]/g) || []).length, 0);
    const readCalls = [...code.matchAll(/\b(?:getchar|fgets)\s*\(/g)].length;
    return Array.from({ length: Math.max(count + readCalls, 0) }, (_, index) => prompts[index] || "");
  }
  if (lang === "cpp") {
    const reads = [...code.matchAll(/\bcin\s*>>/g)].length + [...code.matchAll(/\bgetline\s*\(/g)].length;
    const prompts = [...code.matchAll(/\bcout\s*<<\s*(["'])(.*?)\1/g)].map((match) => match[2]);
    return Array.from({ length: reads }, (_, index) => prompts[index] || "");
  }
  if (lang === "java") {
    const reads = [...code.matchAll(/\.(?:next|nextInt|nextLine|nextDouble|nextFloat|nextLong|nextBoolean)\s*\(/g)].length;
    const prompts = [...code.matchAll(/System\.out\.print(?:ln)?\s*\(\s*(["'])(.*?)\1/g)].map((match) => match[2]);
    return Array.from({ length: reads }, (_, index) => prompts[index] || "");
  }
  if (["javascript", "nodejs", "typescript"].includes(lang)) {
    return [...code.matchAll(/\.question\s*\(\s*(["'`])([\s\S]*?)\1/g)].map((match) => match[2]);
  }
  if (lang === "php") {
    const prompts = [...code.matchAll(/\breadline\s*\(\s*(?:(["'])(.*?)\1)?\s*\)/g)].map((match) => (match[2] || "").trim());
    const stdinReads = [...code.matchAll(/\bfgets\s*\(\s*STDIN\s*\)/g)].length;
    return [...prompts, ...Array.from({ length: stdinReads }, () => "")];
  }
  return [];
}

function formatProgramOutput(stdout, transcript) {
  let remaining = String(stdout || "");
  const enteredLines = (transcript?.answers || []).map((answer, index) => {
    const prompt = String(transcript.prompts?.[index] || "").trim();
    if (prompt) {
      const promptIndex = remaining.indexOf(prompt);
      if (promptIndex >= 0) remaining = `${remaining.slice(0, promptIndex)}${remaining.slice(promptIndex + prompt.length)}`;
    }
    return `${prompt ? `${prompt} ` : ""}${answer}`;
  });
  const outputLines = remaining.replace(/^\s+/, "");
  return [...enteredLines, outputLines].filter(Boolean).join("\n");
}

export function InterviewRoom({ roomCode, user, onNavigate }) {
  const [room, setRoom] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mediaWarning, setMediaWarning] = useState("");

  const [wsState, setWsState] = useState("connecting");
  const [roomPhase, setRoomPhase] = useState("initializing"); // initializing | waiting | in_call | rejected
  const [peerPresent, setPeerPresent] = useState(false);
  const [peerName, setPeerName] = useState("");
  const [waitingCandidateName, setWaitingCandidateName] = useState("");
  const [rtcState, setRtcState] = useState("new");

  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [screenSharing, setScreenSharing] = useState(false);
  const [peerMedia, setPeerMedia] = useState({ mic: true, cam: true, screen: false });

  // AI Proctoring
  const [detectionCount, setDetectionCount] = useState(0);
  const [proctoringLogs, setProctoringLogs] = useState([]);
  const [latestAlert, setLatestAlert] = useState(null);
  const [detectorStatus, setDetectorStatus] = useState("idle");
  const [detectorMessage, setDetectorMessage] = useState("");

  // Layout & Resizable Split
  const [layoutMode, setLayoutMode] = useState("balanced"); // balanced | video | coding
  const [codingFocused, setCodingFocused] = useState(false);
  const [leftPanePct, setLeftPanePct] = useState(36);
  const [activeTab, setActiveTab] = useState("output"); // output | problem | evaluation | proctoring
  const draggingRef = useRef(false);
  const workspaceRef = useRef(null);

  // Collaborative Coding & Execution
  const [language, setLanguage] = useState("python");
  const [code, setCode] = useState(LANGUAGE_STARTERS.python);
  const [candidateCodeAvailable, setCandidateCodeAvailable] = useState(false);
  const [remoteCursor, setRemoteCursor] = useState(null);
  const [inputSession, setInputSession] = useState(null);
  const [inputValue, setInputValue] = useState("");
  const [runBusy, setRunBusy] = useState(false);
  const runLockRef = useRef(false);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [execOutput, setExecOutput] = useState(null);
  const [testResults, setTestResults] = useState(null);
  const [errorLine, setErrorLine] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [aiEvaluation, setAiEvaluation] = useState(null);
  const [submissions, setSubmissions] = useState([]);

  // Coding Question State
  const [sharedProblem, setSharedProblem] = useState(null);
  const [sharedQuestions, setSharedQuestions] = useState([]);
  const sharedQuestionsRef = useRef([]);
  const [questionText, setQuestionText] = useState("");
  const [questionBusy, setQuestionBusy] = useState(false);
  const [questionNotice, setQuestionNotice] = useState("");
  const questionPanelRef = useRef(null);

  // Recruiter Private Evaluation
  const [recruiterEval, setRecruiterEval] = useState({ rating: 4, private_feedback: "", recruiter_notes: "" });
  const [evalNotice, setEvalNotice] = useState("");

  // Recruiter Recording
  const [isRecording, setIsRecording] = useState(false);
  const [recordingNotice, setRecordingNotice] = useState("");
  const mediaRecorderRef = useRef(null);
  const recordedChunksRef = useRef([]);

  const localVideoRef = useRef(null);
  const proctorVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const localStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const remoteStreamRef = useRef(null);
  const pcRef = useRef(null);
  const wsRef = useRef(null);
  const pendingIceRef = useRef([]);
  const intentionalCloseRef = useRef(false);
  const reconnectTimerRef = useRef(null);
  const codeSyncTimerRef = useRef(null);
  const detectionStateRef = useRef({});
  const detectionInFlightRef = useRef(false);
  const cameraFeedAlertRef = useRef(false);

  function attachLocalVideo() {
    if (localVideoRef.current && localStreamRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current;
    }
    if (proctorVideoRef.current && localStreamRef.current && proctorVideoRef.current.srcObject !== localStreamRef.current) {
      proctorVideoRef.current.srcObject = localStreamRef.current;
      proctorVideoRef.current.play?.().catch(() => {});
    }
  }

  function stopAllMedia() {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (proctorVideoRef.current) proctorVideoRef.current.srcObject = null;
  }

  function closePeerConnection() {
    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch (_e) {}
      pcRef.current = null;
    }
    pendingIceRef.current = [];
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    remoteStreamRef.current = null;
    setRtcState("new");
  }

  async function initMedia() {
    setMediaWarning("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaWarning("Your browser does not support camera/microphone access.");
      return null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localStreamRef.current = stream;
      setMicOn(true);
      setCamOn(true);
      attachLocalVideo();
      return stream;
    } catch (_err) {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
        localStreamRef.current = audioOnly;
        setMicOn(true);
        setCamOn(false);
        setMediaWarning("Camera unavailable or permission denied. Joined with audio only.");
        attachLocalVideo();
        return audioOnly;
      } catch (_audioErr) {
        setMicOn(false);
        setCamOn(false);
        setMediaWarning("Camera and microphone permissions were denied. Enable them in browser settings to speak or share video.");
        return null;
      }
    }
  }

  function createPeerConnection() {
    if (pcRef.current) return pcRef.current;
    const pc = new RTCPeerConnection(ICE_SERVERS);
    pcRef.current = pc;

    const remoteStream = new MediaStream();
    remoteStreamRef.current = remoteStream;
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        pc.addTrack(track, localStreamRef.current);
      });
    }

    pc.onicecandidate = (event) => {
      if (event.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "ice-candidate", candidate: event.candidate }));
      }
    };

    pc.ontrack = (event) => {
      const stream = remoteStreamRef.current || new MediaStream();
      remoteStreamRef.current = stream;
      event.streams?.[0]?.getTracks().forEach((t) => {
        if (!stream.getTracks().some((existing) => existing.id === t.id)) {
          stream.addTrack(t);
        }
      });
      if (!event.streams?.length && event.track) {
        if (!stream.getTracks().some((existing) => existing.id === event.track.id)) {
          stream.addTrack(event.track);
        }
      }
      if (remoteVideoRef.current) {
        remoteVideoRef.current.srcObject = stream;
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      setRtcState(state);
      if (state === "failed") {
        pc.restartIce?.();
      }
    };

    return pc;
  }

  async function startOffer() {
    const pc = createPeerConnection();
    setRtcState("connecting");
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
    await pc.setLocalDescription(offer);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "offer", sdp: pc.localDescription }));
    }
  }

  async function handleOffer(sdp) {
    const pc = createPeerConnection();
    setRtcState("connecting");
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    while (pendingIceRef.current.length > 0) {
      const c = pendingIceRef.current.shift();
      await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "answer", sdp: pc.localDescription }));
    }
  }

  async function handleAnswer(sdp) {
    if (!pcRef.current) return;
    await pcRef.current.setRemoteDescription(new RTCSessionDescription(sdp));
    while (pendingIceRef.current.length > 0) {
      const c = pendingIceRef.current.shift();
      await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
    }
  }

  async function handleIceCandidate(candidate) {
    if (!candidate) return;
    if (!pcRef.current || !pcRef.current.remoteDescription) {
      pendingIceRef.current.push(candidate);
      return;
    }
    await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
  }

  function connectSignaling(viewerRole) {
    const token =
      localStorage.getItem("skillsphere_token") ||
      sessionStorage.getItem("skillsphere_token");
    if (!token) {
      setError("Authentication token missing. Please sign in again.");
      return;
    }
    const ws = new WebSocket(`${wsBaseUrl()}/ws/interview/${encodeURIComponent(roomCode)}`);
    wsRef.current = ws;
    setWsState("connecting");

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "auth", token }));
      setWsState("connected");
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === "error") {
        setError(msg.message || "Unable to connect to interview room.");
        intentionalCloseRef.current = true;
        ws.close();
        return;
      }

      if (msg.type === "room_state") {
        setRoomPhase("in_call");
        if (msg.candidate_present && !msg.admitted) {
          setWaitingCandidateName(msg.candidate_name || "Candidate");
        } else if (msg.candidate_present && msg.admitted) {
          setPeerPresent(true);
          setPeerName(msg.candidate_name || "Candidate");
        }
        return;
      }

      if (msg.type === "waiting_room") {
        setRoomPhase("waiting");
        return;
      }

      if (msg.type === "candidate_waiting") {
        setWaitingCandidateName(msg.candidate_name || "Candidate");
        return;
      }

      if (msg.type === "admitted") {
        setRoomPhase("in_call");
        setPeerPresent(Boolean(msg.recruiter_present));
        if (msg.recruiter_name) setPeerName(msg.recruiter_name);
        createPeerConnection();
        return;
      }

      if (msg.type === "rejected") {
        setRoomPhase("rejected");
        intentionalCloseRef.current = true;
        closePeerConnection();
        ws.close();
        return;
      }

      if (msg.type === "peer_joined") {
        setPeerPresent(true);
        setPeerName(msg.name || (msg.role === "recruiter" ? "Recruiter" : "Candidate"));
        setWaitingCandidateName("");
        if (viewerRole === "recruiter") {
          closePeerConnection();
          await startOffer();
        }
        return;
      }

      if (msg.type === "peer_left" || msg.type === "leave") {
        setPeerPresent(false);
        setWaitingCandidateName("");
        closePeerConnection();
        return;
      }

      if (msg.type === "media_state") {
        setPeerMedia({
          mic: msg.mic ?? true,
          cam: msg.cam ?? true,
          screen: msg.screen ?? false,
        });
        return;
      }

      if (msg.type === "proctoring_state" || msg.type === "proctoring_update") {
        setDetectionCount(Number(msg.detection_count ?? msg.warning_count ?? 0));
        if (Array.isArray(msg.logs)) setProctoringLogs(msg.logs);
        if (msg.latest_alert) setLatestAlert(msg.latest_alert);
        return;
      }

      if (msg.type === "collab_state") {
        if (typeof msg.code === "string") setCode(msg.code);
        if (msg.language) setLanguage(msg.language);
        if (msg.problem) setSharedProblem(msg.problem);
        if (Array.isArray(msg.questions) || msg.problem) {
          const nextQuestions = questionsFromRoom({ shared_questions: msg.questions, shared_problem: msg.problem });
          sharedQuestionsRef.current = nextQuestions;
          setSharedQuestions(nextQuestions);
        }
        if (msg.layout_mode) setLayoutMode(msg.layout_mode);
        return;
      }

      if (msg.type === "code_change") {
        if (typeof msg.code === "string") setCode(msg.code);
        if (msg.language) setLanguage(msg.language);
        if (msg.from_role === "candidate") setCandidateCodeAvailable(true);
        return;
      }

      if (msg.type === "cursor_change") {
        setRemoteCursor(msg.cursor || null);
        return;
      }

      if (msg.type === "problem_change") {
        const problem = msg.problem || null;
        setSharedProblem(problem);
        if (problem) {
          const nextQuestions = normalizeSharedQuestions([...sharedQuestionsRef.current, problem]);
          if (viewerRole === "candidate" && nextQuestions.length > sharedQuestionsRef.current.length) {
            setQuestionNotice("The recruiter shared a coding question.");
          }
          sharedQuestionsRef.current = nextQuestions;
          setSharedQuestions(nextQuestions);
        }
        setActiveTab("problem");
        return;
      }

      if (msg.type === "questions_change") {
        const nextQuestions = questionsFromRoom({ shared_questions: msg.questions, shared_problem: msg.problem });
        if (nextQuestions.length || Array.isArray(msg.questions)) {
          if (viewerRole === "candidate" && nextQuestions.length > sharedQuestionsRef.current.length) {
            setQuestionNotice("The recruiter shared a coding question.");
          }
          sharedQuestionsRef.current = nextQuestions;
          setSharedQuestions(nextQuestions);
        }
        if (msg.problem) setSharedProblem(msg.problem);
        setActiveTab("problem");
        return;
      }

      if (msg.type === "layout_change") {
        if (msg.layout_mode) setLayoutMode(msg.layout_mode);
        return;
      }

      if (msg.type === "submission_update") {
        if (msg.submission) setSubmissions((prev) => [msg.submission, ...prev]);
        if (msg.evaluation) {
          setAiEvaluation(msg.evaluation);
          if (viewerRole === "recruiter") setActiveTab("evaluation");
        }
        return;
      }

      if (msg.type === "execution_output" && msg.result) {
        if (msg.result.mode === "sample_tests") {
          setTestResults(msg.result.test_summary);
          setExecOutput(null);
        } else {
          setExecOutput(msg.result.execution);
          setTestResults(null);
        }
        setActiveTab("output");
        return;
      }

      if (msg.type === "interview_ended") {
        if (isRecording) stopRecording();
        intentionalCloseRef.current = true;
        closePeerConnection();
        stopAllMedia();
        ws.close();
        onNavigate(viewerRole === "recruiter" ? "interview-records" : "interviews");
        return;
      }

      if (msg.type === "offer") {
        await handleOffer(msg.sdp);
        return;
      }

      if (msg.type === "answer") {
        await handleAnswer(msg.sdp);
        return;
      }

      if (msg.type === "ice-candidate") {
        await handleIceCandidate(msg.candidate);
      }
    };

    ws.onclose = () => {
      if (intentionalCloseRef.current) {
        setWsState("closed");
        return;
      }
      setWsState("reconnecting");
      reconnectTimerRef.current = window.setTimeout(() => {
        if (!intentionalCloseRef.current) {
          connectSignaling(viewerRole);
        }
      }, 2500);
    };
  }

  useEffect(() => {
    let active = true;
    intentionalCloseRef.current = false;

    async function boot() {
      setLoading(true);
      setError("");
      try {
        const roomData = await api(`/api/interviews/room/${encodeURIComponent(roomCode)}`);
        if (!active) return;
        setRoom(roomData);
        if (roomData.shared_problem) setSharedProblem(roomData.shared_problem);
        const initialQuestions = questionsFromRoom(roomData);
        sharedQuestionsRef.current = initialQuestions;
        setSharedQuestions(initialQuestions);
        if (Array.isArray(roomData.code_submissions)) setSubmissions([...roomData.code_submissions].reverse());
        if (Array.isArray(roomData.ai_evaluations) && roomData.ai_evaluations.length > 0) {
          setAiEvaluation(roomData.ai_evaluations[roomData.ai_evaluations.length - 1]);
        }
        if (roomData.viewer_role === "recruiter") {
          setRecruiterEval({
            rating: roomData.rating || 4,
            private_feedback: roomData.private_feedback || "",
            recruiter_notes: roomData.recruiter_notes || "",
          });
        }
        setRoomPhase(roomData.viewer_role === "recruiter" ? "in_call" : "waiting");
        await initMedia();
        if (!active) return;
        connectSignaling(roomData.viewer_role);
      } catch (err) {
        if (active) setError(err.message);
      } finally {
        if (active) setLoading(false);
      }
    }

    boot();

    return () => {
      active = false;
      intentionalCloseRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (codeSyncTimerRef.current) clearTimeout(codeSyncTimerRef.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch (_e) {}
      }
      closePeerConnection();
      stopAllMedia();
    };
  }, [roomCode]);

  useEffect(() => {
    attachLocalVideo();
  }, [roomPhase, loading, layoutMode]);

  // WebSocket broadcasts give immediate updates; polling also keeps questions
  // synchronized if the API and signaling sockets are served by different workers.
  useEffect(() => {
    if (!room) return undefined;
    let active = true;
    const syncQuestions = async () => {
      try {
        const latest = await api(`/api/interviews/room/${encodeURIComponent(roomCode)}`);
        if (!active) return;
        const latestQuestions = questionsFromRoom(latest);
        if (room.viewer_role === "candidate" && latestQuestions.length > sharedQuestionsRef.current.length) {
          setQuestionNotice("The recruiter shared a coding question.");
        }
        sharedQuestionsRef.current = latestQuestions;
        setSharedQuestions(latestQuestions);
        setSharedProblem(latest.shared_problem || null);
        const persistedCount = Number(latest.proctoring_warning_count);
        if (Number.isFinite(persistedCount)) setDetectionCount(persistedCount);
        if (Array.isArray(latest.proctoring_logs)) {
          setProctoringLogs(latest.proctoring_logs);
          if (latest.proctoring_logs.length) setLatestAlert(latest.proctoring_logs[latest.proctoring_logs.length - 1]);
        }
      } catch {
        // The room may close while this page is mounted; the signaling event handles that state.
      }
    };
    syncQuestions();
    const timer = window.setInterval(syncQuestions, 1500);
    const refreshOnFocus = () => syncQuestions();
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [room, roomCode]);

  useEffect(() => {
    sharedQuestionsRef.current = sharedQuestions;
  }, [sharedQuestions]);

  // Bring the candidate directly to the shared task when it arrives, including
  // when it is delivered by the room API poll instead of the live socket.
  useEffect(() => {
    if (room?.viewer_role !== "candidate" || !questionNotice || !sharedQuestions.length || roomPhase !== "in_call") return;
    questionPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [questionNotice, room?.viewer_role, roomPhase, sharedQuestions.length]);

  // Resizable split drag listeners
  useEffect(() => {
    function onMove(e) {
      if (!draggingRef.current || !workspaceRef.current) return;
      const rect = workspaceRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setLeftPanePct(Math.max(22, Math.min(68, pct)));
    }
    function onUp() {
      draggingRef.current = false;
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  // Continuously monitor the camera stream, including while the visible tile is
  // showing a shared screen. A single detection is logged once until it clears.
  useEffect(() => {
    if (!room || room.viewer_role !== "candidate" || roomPhase !== "in_call" || !camOn) {
      return undefined;
    }

    let cancelled = false;
    let timer = null;
    let model = null;

    async function startProctoring() {
      setDetectorStatus("loading");
      setDetectorMessage("");
      try {
        model = await loadObjectDetector();
        if (cancelled) return;
        setDetectorStatus("active");
        timer = window.setInterval(async () => {
          if (cancelled || detectionInFlightRef.current || !proctorVideoRef.current) return;
          detectionInFlightRef.current = true;
          try {
            const detectedHits = await analyzeVideoFrame(model, proctorVideoRef.current);
            if (cancelled) return;
            // Black/unavailable camera frames already have a dedicated,
            // latched event; don't also record them as a missing candidate.
            const hits = cameraFeedAlertRef.current
              ? detectedHits.filter((hit) => hit.event_type !== "candidate_not_visible")
              : detectedHits;
            const now = Date.now();
            const readyEpisodes = updateDetectionEpisodes(detectionStateRef.current, hits, now);
            for (const episode of readyEpisodes) {
              if (wsRef.current?.readyState !== WebSocket.OPEN) continue;
              wsRef.current.send(JSON.stringify({
                type: "proctoring_detection",
                event_type: episode.hit.event_type,
                label: episode.hit.label,
                confidence: episode.hit.confidence,
              }));
              episode.reported = true;
            }
          } catch (err) {
            if (!cancelled) {
              setDetectorStatus("unavailable");
              setDetectorMessage(err?.message || "Camera frame analysis failed.");
              if (timer) window.clearInterval(timer);
            }
          } finally {
            detectionInFlightRef.current = false;
          }
        }, 1800);
      } catch (err) {
        if (!cancelled) {
          setDetectorStatus("unavailable");
          setDetectorMessage(err?.message || "The AI proctoring model could not be loaded.");
        }
      }
    }

    startProctoring();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [room, roomPhase, camOn]);

  // Report sustained black/unavailable camera feed only; brief frame drops and
  // ordinary lighting variation are ignored to avoid noisy proctoring alerts.
  useEffect(() => {
    if (!room || room.viewer_role !== "candidate" || roomPhase !== "in_call") return undefined;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      sendMediaState(micOn, camOn, screenSharing);
    }
    if (!camOn || screenSharing) {
      cameraFeedAlertRef.current = false;
      if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: "camera_feed_restored" }));
      return undefined;
    }

    let blackFrames = 0;
    let unavailableFrames = 0;
    let clearFrames = 0;
    let timer;
    const canvas = document.createElement("canvas");
    canvas.width = 16;
    canvas.height = 9;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const reportUnavailable = () => {
      if (cameraFeedAlertRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
      cameraFeedAlertRef.current = true;
      wsRef.current.send(JSON.stringify({ type: "proctoring_detection", event_type: "camera_feed_unavailable", label: "Candidate camera feed was black or unavailable for several seconds", confidence: 1 }));
    };
    timer = window.setInterval(() => {
      const video = localVideoRef.current;
      const track = localStreamRef.current?.getVideoTracks?.()[0];
      if (!video || !track || track.readyState === "ended" || track.muted || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight || !context) {
        unavailableFrames += 1;
        blackFrames = 0;
        clearFrames = 0;
        if (unavailableFrames >= 5) reportUnavailable();
        return;
      }
      unavailableFrames = 0;
      try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let brightness = 0;
        let nearBlack = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const value = (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
          brightness += value;
          if (pixels[i] <= 5 && pixels[i + 1] <= 5 && pixels[i + 2] <= 5) nearBlack += 1;
        }
        const sampleCount = pixels.length / 4;
        const isBlackFeed = brightness / sampleCount <= 3 && nearBlack / sampleCount >= 0.985;
        if (isBlackFeed) {
          blackFrames += 1;
          clearFrames = 0;
          if (blackFrames >= 6) reportUnavailable();
        } else {
          blackFrames = 0;
          clearFrames += 1;
          if (cameraFeedAlertRef.current && clearFrames >= 3) {
            cameraFeedAlertRef.current = false;
            if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: "camera_feed_restored" }));
          }
        }
      } catch (_err) {
        // A transient frame read failure is not enough to raise a warning.
        unavailableFrames = 0;
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [room, roomPhase, camOn, screenSharing, micOn]);

  function sendMediaState(nextMic, nextCam, nextScreen) {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "media_state", mic: nextMic, cam: nextCam, screen: nextScreen }));
    }
  }

  function toggleMic() {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !micOn;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = next;
    });
    setMicOn(next);
    sendMediaState(next, camOn, screenSharing);
  }

  function toggleCam() {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !camOn;
    stream.getVideoTracks().forEach((t) => {
      t.enabled = next;
    });
    setCamOn(next);
    sendMediaState(micOn, next, screenSharing);
  }

  async function toggleScreenShare() {
    if (screenSharing) {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
        screenStreamRef.current = null;
      }
      const camTrack = localStreamRef.current?.getVideoTracks()?.[0] || null;
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === "video");
      if (sender && camTrack) await sender.replaceTrack(camTrack);
      if (localVideoRef.current && localStreamRef.current) localVideoRef.current.srcObject = localStreamRef.current;
      setScreenSharing(false);
      sendMediaState(micOn, camOn, false);
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaWarning("Screen sharing is not supported in this browser.");
      return;
    }
    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = displayStream.getVideoTracks()[0];
      screenStreamRef.current = displayStream;
      const sender = pcRef.current?.getSenders().find((s) => s.track?.kind === "video");
      if (sender) await sender.replaceTrack(screenTrack);
      if (localVideoRef.current) localVideoRef.current.srcObject = displayStream;
      setScreenSharing(true);
      sendMediaState(micOn, camOn, true);

      screenTrack.onended = () => {
        if (screenStreamRef.current) {
          const camTrack = localStreamRef.current?.getVideoTracks()?.[0] || null;
          const vidSender = pcRef.current?.getSenders().find((s) => s.track?.kind === "video");
          if (vidSender && camTrack) vidSender.replaceTrack(camTrack).catch(() => {});
          if (localVideoRef.current && localStreamRef.current) localVideoRef.current.srcObject = localStreamRef.current;
          screenStreamRef.current = null;
          setScreenSharing(false);
          sendMediaState(micOn, camOn, false);
        }
      };
    } catch (_err) {}
  }

  function handleCodeChange(nextCode) {
    if (!isRecruiter) setCandidateCodeAvailable(true);
    setCode(nextCode);
    if (codeSyncTimerRef.current) clearTimeout(codeSyncTimerRef.current);
    codeSyncTimerRef.current = window.setTimeout(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: "code_change", code: nextCode, language }));
      }
    }, 120);
  }

  function handleLanguageChange(nextLang) {
    if (!isRecruiter) setCandidateCodeAvailable(true);
    setLanguage(nextLang);
    const starter = LANGUAGE_STARTERS[nextLang] || "";
    setCode(starter);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "code_change", code: starter, language: nextLang }));
    }
  }

  function handleCursorChange(cursor) {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "cursor_change", cursor }));
    }
  }

  async function shareQuestion() {
    const text = questionText.trim();
    if (!text || questionBusy) return;
    setQuestionBusy(true);
    setQuestionNotice("");
    setError("");
    try {
      try {
        const result = await api(`/api/interviews/room/${encodeURIComponent(roomCode)}/questions`, {
          method: "POST",
          body: JSON.stringify({ title: `Question ${sharedQuestions.length + 1}`, description: text }),
        });
        if (!result.question || !Array.isArray(result.questions)) {
          throw new Error("The interview server did not confirm that the question was saved.");
        }
        const savedQuestions = normalizeSharedQuestions(result.questions);
        sharedQuestionsRef.current = savedQuestions;
        setSharedQuestions(savedQuestions);
        setSharedProblem(result.question);
        // Broadcast the API-confirmed list over the live room socket as well.
        // MongoDB polling remains the fallback if the candidate is reconnecting.
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "questions_change", questions: savedQuestions }));
        }
        setQuestionNotice(peerPresent
          ? "Question saved and shared live with the candidate."
          : "Question saved. It will appear for the candidate when they join the room.");
      } catch (requestError) {
        // Compatibility with an already-running backend that predates the questions API.
        if (requestError.status !== 404 || !/^not found$/i.test(requestError.message)) {
          throw requestError;
        }
        const socketReady = await waitForOpenSocket(wsRef.current);
        if (!socketReady || wsRef.current?.readyState !== WebSocket.OPEN) {
          throw new Error("The current FastAPI server does not have the questions API, and the live connection is unavailable. Restart FastAPI from the SkillSphere backend folder.");
        }
        const question = {
          id: `live-${Date.now()}`,
          title: `Question ${sharedQuestions.length + 1}`,
          description: text,
          sample_test_cases: [],
          hidden_test_cases: [],
          created_at: new Date().toISOString(),
        };
        const nextQuestions = [...sharedQuestions, question];
        const legacyProblem = { ...question, questions: nextQuestions };
        wsRef.current.send(JSON.stringify({ type: "problem_change", problem: legacyProblem }));
        setSharedQuestions(nextQuestions);
        setSharedProblem(question);
        setQuestionNotice("Question shared live and saved with the interview.");
      }
      setQuestionText("");
    } catch (err) {
      setError(`Could not share the coding question: ${err.message}`);
    } finally {
      setQuestionBusy(false);
    }
  }

  function switchLayout(mode) {
    setLayoutMode(mode);
    if (room?.viewer_role === "recruiter" && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "layout_change", layout_mode: mode }));
    }
  }

  async function runCode(useSampleTests = false, stdinValue = null, interactiveTranscript = null) {
    if (runLockRef.current) return;
    if (!useSampleTests && stdinValue === null) {
      const prompts = codeInputPrompts(language, code);
      if (prompts.length) {
        setError("");
        setErrorLine(null);
        setErrorMessage("");
        setExecOutput(null);
        setTestResults(null);
        setInputValue("");
        setInputSession({ prompts, answers: [] });
        setActiveTab("output");
        return;
      }
    }
    runLockRef.current = true;
    setInputSession(null);
    setRunBusy(true);
    setExecOutput(null);
    setTestResults(null);
    setError("");
    setErrorLine(null);
    setErrorMessage("");
    try {
      const res = await api(`/api/interviews/room/${encodeURIComponent(roomCode)}/code/run`, {
        method: "POST",
        body: JSON.stringify({
          language,
          code,
          stdin: stdinValue || "",
          sample_test_cases: useSampleTests ? (sharedProblem?.sample_test_cases || []) : [],
        }),
      });
      if (res.mode === "sample_tests") {
        setTestResults(res.test_summary);
        setExecOutput(null);
      } else {
        setExecOutput(interactiveTranscript
          ? { ...res.execution, stdout: formatProgramOutput(res.execution?.stdout, interactiveTranscript) }
          : res.execution);
        setTestResults(null);
        const errText = res.execution?.compile_output || res.execution?.stderr || "";
        if (errText) {
          const lineMatch = errText.match(/line\s+(\d+)|:(\d+):/i);
          setErrorLine(lineMatch ? Number(lineMatch[1] || lineMatch[2]) : 1);
          setErrorMessage(errText.split("\n")[0]);
        }
      }
      setActiveTab("output");
    } catch (err) {
      const endpoint = `${API_URL}/api/interviews/room/${encodeURIComponent(roomCode)}/code/run`;
      const status = Number(err.status || 0);
      const detail = status === 404 && /interview room not found/i.test(err.message)
        ? `This interview room no longer exists or the link is incorrect. Reopen the active invitation and try again. (${err.message})`
        : status === 404
        ? `The connected FastAPI server returned HTTP 404 for POST ${endpoint}. This endpoint is registered by the SkillSphere interview router; restart the backend from the current project with “uvicorn main:app --reload” in the backend folder. (${err.message})`
        : `Run Code request failed${status ? ` (HTTP ${status})` : ""}: ${err.message}`;
      setError("");
      setExecOutput({
        status: status === 404 ? "Run Code API Not Found" : "Execution Request Failed",
        stdout: "",
        stderr: detail,
        compile_output: "",
        time: 0,
        memory: 0,
        runtime: "api",
      });
      setTestResults(null);
      setActiveTab("output");
    } finally {
      runLockRef.current = false;
      setRunBusy(false);
    }
  }

  function continueInteractiveInput(event) {
    event.preventDefault();
    if (!inputSession || runBusy) return;
    const answers = [...inputSession.answers, inputValue];
    setInputValue("");
    if (answers.length < inputSession.prompts.length) {
      setInputSession({ ...inputSession, answers });
      return;
    }
    setInputSession(null);
    runCode(false, answers.join("\n"), { prompts: inputSession.prompts, answers });
  }

  function addInteractiveInput() {
    if (!inputSession) return;
    setInputSession({ ...inputSession, prompts: [...inputSession.prompts, ""] });
  }

  async function submitCode() {
    setSubmitBusy(true);
    setError("");
    setErrorLine(null);
    setErrorMessage("");
    try {
      const res = await api(`/api/interviews/room/${encodeURIComponent(roomCode)}/code/submit`, {
        method: "POST",
        body: JSON.stringify({
          language,
          code,
          problem_title: sharedProblem?.title || "Live Coding Problem",
          problem_description: sharedProblem?.description || "",
          sample_test_cases: sharedProblem?.sample_test_cases || [],
          hidden_test_cases: sharedProblem?.hidden_test_cases || [],
        }),
      });
      if (res.submission?.test_summary) setTestResults(res.submission.test_summary);
      if (res.evaluation) setAiEvaluation(res.evaluation);
      setActiveTab("evaluation");
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitBusy(false);
    }
  }

  async function saveSnapshot() {
    try {
      await api(`/api/interviews/room/${encodeURIComponent(roomCode)}/code/snapshot`, {
        method: "POST",
        body: JSON.stringify({ language, code, label: `Snapshot (${language})` }),
      });
      setEvalNotice("Code snapshot saved to interview history.");
      setTimeout(() => setEvalNotice(""), 3000);
    } catch (err) {
      setError(err.message);
    }
  }

  async function saveRecruiterEvaluation(e) {
    e.preventDefault();
    if (!room?.id) return;
    try {
      await api(`/api/interviews/${room.id}/feedback`, {
        method: "PATCH",
        body: JSON.stringify({
          rating: Number(recruiterEval.rating),
          private_feedback: recruiterEval.private_feedback,
          recruiter_notes: recruiterEval.recruiter_notes,
        }),
      });
      setEvalNotice("Recruiter rating and feedback saved.");
      setTimeout(() => setEvalNotice(""), 3000);
    } catch (err) {
      setError(err.message);
    }
  }

  function startRecording() {
    if (room?.viewer_role !== "recruiter") return;
    const streamToRecord = remoteStreamRef.current?.getTracks().length
      ? remoteStreamRef.current
      : localStreamRef.current;
    if (!streamToRecord || !window.MediaRecorder) {
      setError("No active media stream available to record.");
      return;
    }
    recordedChunksRef.current = [];
    const supportedMimeType = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]
      .find((type) => MediaRecorder.isTypeSupported?.(type));
    const recorder = new MediaRecorder(streamToRecord, supportedMimeType ? { mimeType: supportedMimeType } : undefined);
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recordedChunksRef.current.push(e.data);
    };
    recorder.onstop = async () => {
      const blob = new Blob(recordedChunksRef.current, { type: "video/webm" });
      if (blob.size > 0) {
        const formData = new FormData();
        const extension = blob.type.includes("mp4") ? "mp4" : "webm";
        formData.append("file", blob, `interview_${roomCode}.${extension}`);
        try {
          await api(`/api/interviews/room/${encodeURIComponent(roomCode)}/recording`, {
            method: "POST",
            body: formData,
          });
          setRecordingNotice("Interview recording saved to Interview Records.");
        } catch (err) {
          setError(err.message);
        }
      }
      setIsRecording(false);
    };
    recorder.start(1000);
    mediaRecorderRef.current = recorder;
    setIsRecording(true);
    setRecordingNotice("Recording in progress…");
  }

  function stopRecording() {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      const recorder = mediaRecorderRef.current;
      return new Promise(resolve => {
        const onStop = recorder.onstop;
        recorder.onstop = async event => {
          try { await onStop?.(event); } finally { resolve(); }
        };
        recorder.stop();
      });
    }
    return Promise.resolve();
  }

  function admitCandidate() {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "admit_candidate" }));
      setWaitingCandidateName("");
    }
  }

  function rejectCandidate() {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "reject_candidate" }));
      setWaitingCandidateName("");
    }
  }

  function leaveInterview() {
    if (isRecording) stopRecording();
    intentionalCloseRef.current = true;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "leave" }));
      wsRef.current.close();
    }
    closePeerConnection();
    stopAllMedia();
    onNavigate("interviews");
  }

  async function endInterview() {
    if (!window.confirm("End this interview for both participants?")) return;
    if (mediaRecorderRef.current?.state === "recording") await stopRecording();
    try {
      const result = await api(`/api/interviews/room/${encodeURIComponent(roomCode)}/end`, {
        method: "POST",
        body: JSON.stringify({ latest_shared_code: candidateCodeAvailable ? code : "", language }),
      });
      if (result.final_coding_record?.evaluation) setAiEvaluation(result.final_coding_record.evaluation);
    } catch (err) {
      setError(err.message);
      return;
    }
    intentionalCloseRef.current = true;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.close();
    }
    closePeerConnection();
    stopAllMedia();
    onNavigate(isRecruiter ? "interview-records" : "interviews");
  }

  if (loading) {
    return (
      <section className="dashboard-page">
        <div className="loading">Connecting to interview room…</div>
      </section>
    );
  }

  if (error && !room) {
    return (
      <section className="dashboard-page">
        <StatusMessage tone="error">{error}</StatusMessage>
        <button className="secondary-button" onClick={() => onNavigate("interviews")}>
          ← Back to Interviews
        </button>
      </section>
    );
  }

  const isRecruiter = room?.viewer_role === "recruiter";
  const selfName = user?.full_name || (isRecruiter ? "Recruiter" : "Candidate");
  const isPreviewLanguage = ["html", "css", "react"].includes(language);

  return (
    <section className={`dashboard-page interview-room-page ${codingFocused ? "coding-focus-active" : ""}`} style={{ maxWidth: "100%" }}>
      <video
        ref={proctorVideoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        tabIndex={-1}
        style={{ position: "fixed", width: 320, height: 240, left: -10000, top: 0, opacity: 0, pointerEvents: "none" }}
      />
      <div className="page-heading" style={{ marginBottom: 12 }}>
        <div>
          <span className="eyebrow">{room?.interview_type} Technical Interview</span>
          <h1 style={{ marginBottom: 4 }}>{room?.job_title}{room?.company_name ? ` · ${room.company_name}` : ""}</h1>
          <p className="muted" style={{ margin: 0 }}>
            Host: {room?.recruiter_name} · Candidate: {room?.candidate_name} · {room?.duration_minutes} min
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span className={`status-badge ${detectionCount > 0 ? "status-draft" : "status-published"}`}>
            Suspicious Detections: {detectionCount}
          </span>
          {!isRecruiter && roomPhase === "in_call" && (
            <span className={`status-badge ${detectorStatus === "active" ? "status-published" : "status-draft"}`} title={detectorMessage || undefined}>
              AI Monitor: {detectorStatus === "active" ? "Active" : detectorStatus === "loading" ? "Loading…" : detectorStatus === "unavailable" ? "Unavailable" : "Standby"}
            </span>
          )}
          <span className={`status-badge status-${wsState === "connected" ? "published" : "draft"}`}>
            Sync: {wsState}
          </span>
          {roomPhase === "in_call" && (
            <span className={`status-badge status-${rtcState === "connected" ? "published" : "draft"}`}>
              Media: {peerPresent ? rtcState : "waiting"}
            </span>
          )}
        </div>
      </div>

      <StatusMessage tone="error">{error}</StatusMessage>
      {mediaWarning && <div className="notice-box" style={{ marginBottom: 10 }}>{mediaWarning}</div>}
      {!isRecruiter && detectorMessage && roomPhase === "in_call" && <div className="notice-box" role="status" style={{ marginBottom: 10 }}>AI proctoring is unavailable: {detectorMessage}</div>}
      {recordingNotice && <div className="success-box" style={{ marginBottom: 10, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <span>{recordingNotice}</span>
        {isRecruiter && recordingNotice.includes("saved") && <button type="button" className="secondary-button" onClick={() => onNavigate("interview-records")}>Open Interview Records</button>}
      </div>}
      {evalNotice && <div className="success-box" style={{ marginBottom: 10 }}>{evalNotice}</div>}
      {latestAlert && roomPhase === "in_call" && (
        <div className="notice-box" style={{ marginBottom: 10, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <span>
            <strong>Suspicious Activity Detected (#{latestAlert.detection_count ?? detectionCount}):</strong> {latestAlert.label} · {new Date(latestAlert.timestamp).toLocaleTimeString()}
          </span>
          <button type="button" className="text-button" onClick={() => setLatestAlert(null)}>Dismiss</button>
        </div>
      )}

      {isRecruiter && waitingCandidateName && (
        <div className="dashboard-panel" style={{ marginBottom: 12, border: "2px solid var(--accent, #2563eb)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div>
              <span className="eyebrow">Waiting Room</span>
              <p style={{ margin: 0 }}><strong>{waitingCandidateName}</strong> is waiting to join the interview.</p>
            </div>
            <div className="row-actions">
              <button className="primary-button" onClick={admitCandidate}>Admit Candidate</button>
              <button className="secondary-button" onClick={rejectCandidate}>Decline</button>
            </div>
          </div>
        </div>
      )}

      {roomPhase === "rejected" ? (
        <div className="dashboard-panel">
          <h2>Access Declined</h2>
          <p className="muted">The recruiter declined entry to this interview session.</p>
          <button className="secondary-button" onClick={() => onNavigate("interviews")}>Back to Interviews</button>
        </div>
      ) : roomPhase === "waiting" && !isRecruiter ? (
        <div className="dashboard-panel" style={{ textAlign: "center", padding: 32 }}>
          <span className="eyebrow">Waiting Room</span>
          <h2>Waiting for {room?.recruiter_name || "the recruiter"} to admit you…</h2>
          <p className="muted">Keep this tab open. Audio, video, and the live coding workspace will connect once you are admitted.</p>
          <div style={{ maxWidth: 360, margin: "20px auto" }}>
            <video ref={localVideoRef} autoPlay muted playsInline style={{ width: "100%", borderRadius: 12, background: "#0f172a", aspectRatio: "16/9", objectFit: "cover" }} />
            <p className="muted" style={{ marginTop: 6 }}>{selfName} (Preview)</p>
          </div>
          <div className="row-actions" style={{ justifyContent: "center", marginTop: 16 }}>
            <button className="secondary-button" onClick={toggleMic}>{micOn ? "Mute Mic" : "Unmute Mic"}</button>
            <button className="secondary-button" onClick={toggleCam}>{camOn ? "Turn Camera Off" : "Turn Camera On"}</button>
            <button className="text-button danger-text" onClick={leaveInterview}>Leave Waiting Room</button>
          </div>
        </div>
      ) : (
        <>
          {isRecruiter && <div className="interview-recording-actions">
            {isRecording ? <button className="secondary-button" onClick={stopRecording}>Stop &amp; Save Recording</button> : <button className="secondary-button" onClick={startRecording}>Record Interview</button>}
            {/* <span className="muted">Recording is optional. Evaluation is saved either way.</span> */}
          </div>}

          <div className={`interview-video-stage ${codingFocused ? "coding-focused" : ""}`}>
            <div className="interview-video-grid">
              <div className="interview-video-tile">
                <video ref={remoteVideoRef} autoPlay playsInline />
                {!peerPresent && <div className="interview-video-placeholder"><strong>{isRecruiter ? "Waiting for candidate…" : "Connecting…"}</strong></div>}
                <span className="interview-video-name">{peerPresent ? `${peerName}${peerMedia.mic ? "" : " · Muted"}${peerMedia.screen ? " · Sharing screen" : ""}` : "Participant"}</span>
              </div>
              <div className="interview-video-tile">
                <video ref={localVideoRef} autoPlay muted playsInline />
                <span className="interview-video-name">{selfName} (You){screenSharing ? " · Sharing screen" : ""}</span>
              </div>
            </div>
            <div className="interview-controls">
              <button type="button" className={`interview-control-button ${micOn ? "" : "is-active"}`} onClick={toggleMic} title={micOn ? "Mute microphone" : "Unmute microphone"} aria-label={micOn ? "Mute microphone" : "Unmute microphone"}>
                {micOn ? <><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3m-4 0h8"/></svg><span className="interview-control-tooltip">Mute</span></> : <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M9 9v3a3 3 0 0 0 5.1 2.1M15 9V6a3 3 0 0 0-5.8-1M5 11a7 7 0 0 0 11.2 5.6M19 11a7 7 0 0 1-.4 2.3M12 18v3m-4 0h8"/></svg><span className="interview-control-tooltip">Unmute</span></>}
              </button>
              <button type="button" className={`interview-control-button ${camOn ? "" : "is-active"}`} onClick={toggleCam} title={camOn ? "Turn camera off" : "Turn camera on"} aria-label={camOn ? "Turn camera off" : "Turn camera on"}>
                {camOn ? <><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg><span className="interview-control-tooltip">Stop video</span></> : <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 3 18 18M16 10l5-3v10l-5-3zM7 6h7a2 2 0 0 1 2 2v1M16 15v1a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 .6-1.4"/></svg><span className="interview-control-tooltip">Start video</span></>}
              </button>
              <button type="button" className={`interview-control-button ${screenSharing ? "is-active" : ""}`} onClick={toggleScreenShare} title={screenSharing ? "Stop screen sharing" : "Share screen"} aria-label={screenSharing ? "Stop screen sharing" : "Share screen"}>
                {screenSharing ? <><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4m-3-9 2-2 2 2m-2-2v5"/></svg><span className="interview-control-tooltip">Stop sharing</span></> : <><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4m0-11v6m-3-3 3-3 3 3"/></svg><span className="interview-control-tooltip">Share screen</span></>}
              </button>
              {isRecruiter ? <button type="button" className="interview-control-button is-danger" onClick={endInterview} title="End interview" aria-label="End interview"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14.5a13 13 0 0 1 16 0l-2.1 3.1a1 1 0 0 1-1.3.3l-2.2-1.2a1 1 0 0 1-.5-1v-1.1a9 9 0 0 0-3.8 0v1.1a1 1 0 0 1-.5 1l-2.2 1.2a1 1 0 0 1-1.3-.3L4 14.5Z"/></svg><span className="interview-control-tooltip">End interview</span></button> : <button type="button" className="interview-control-button is-danger" onClick={leaveInterview} title="Leave interview" aria-label="Leave interview"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14.5a13 13 0 0 1 16 0l-2.1 3.1a1 1 0 0 1-1.3.3l-2.2-1.2a1 1 0 0 1-.5-1v-1.1a9 9 0 0 0-3.8 0v1.1a1 1 0 0 1-.5 1l-2.2 1.2a1 1 0 0 1-1.3-.3L4 14.5Z"/></svg><span className="interview-control-tooltip">Leave interview</span></button>}
            </div>
          </div>

          {room?.instructions && <div className="dashboard-panel interview-instructions"><strong>Interview instructions</strong><p className="muted">{room.instructions}</p></div>}

          <div className="dashboard-panel interview-coding-panel">
            {isRecruiter ? (
              <>
                <div className="interview-coding-questions">
                  <div className="interview-coding-heading">
                    <div><span className="eyebrow">Share with candidate</span><h2>Coding Question</h2></div>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <label style={{ fontSize: "0.9rem", fontWeight: 600 }}>
                      Add a question
                      <textarea rows="3" placeholder="Write a coding question to share with the candidate…" value={questionText} onChange={(e) => setQuestionText(e.target.value)} style={{ marginTop: 6 }} />
                    </label>
                    <div className="row-actions" style={{ gap: 10 }}>
                      <button type="button" className="primary-button" onClick={shareQuestion} disabled={!questionText.trim() || questionBusy}>{questionBusy ? "Sharing…" : "Add & Share Question"}</button>
                    </div>
                    {questionNotice && <p className="success-box" role="status" style={{ margin: 0 }}>{questionNotice}</p>}
                    {sharedQuestions.length > 0 && (
                      <ol className="interview-shared-question-list">
                        {sharedQuestions.map((question, index) => (
                          <li className="interview-shared-question" key={question.id || `${question.created_at || "question"}-${index}`}>
                            <strong>{question.title || `Question ${index + 1}`}</strong>
                            <p>{question.description}</p>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>
                <div className="interview-proctoring-log">
                  <span className="eyebrow">Proctoring Logs ({detectionCount})</span>
                  <div>
                    {proctoringLogs.length === 0 ? <p className="muted">No suspicious activity detected.</p> : <ul>{[...proctoringLogs].reverse().map(log => <li key={log.id || log.timestamp}><strong>{new Date(log.timestamp).toLocaleTimeString()}</strong> — {log.label}{log.detection_count > 0 ? ` (#${log.detection_count})` : ""}</li>)}</ul>}
                  </div>
                </div>
              </>
            ) : (
              /* Candidate coding workflow remains mounted below the call controls. */
              <>
                <div className="interview-coding-heading"><div><span className="eyebrow">Live coding workspace</span></div><button className="secondary-button" onClick={() => setCodingFocused(value => !value)}>{codingFocused ? "Restore Interview View" : "Focus Coding"}</button></div>
                    {sharedQuestions.length > 0 && (
                      <section ref={questionPanelRef} className="interview-shared-question interview-active-question" aria-live="polite">
                        <strong>Questions from your recruiter ({sharedQuestions.length})</strong>
                        <ol className="interview-shared-question-list">
                          {sharedQuestions.map((question, index) => (
                            <li className="interview-shared-question" key={question.id || `${question.created_at || "question"}-${index}`}>
                              <strong>{question.title || `Question ${index + 1}`}</strong>
                              <p>{question.description}</p>
                            </li>
                          ))}
                        </ol>
                      </section>
                    )}
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                      <select value={language} onChange={(e) => handleLanguageChange(e.target.value)} style={{ padding: "6px 10px", borderRadius: 6 }}>
                        {SUPPORTED_LANGUAGES.map((l) => (
                          <option key={l.id} value={l.id}>{l.label}</option>
                        ))}
                      </select>
<h2>Your Solution</h2>
                      <button className="primary-button" style={{ padding: "6px 14px", fontSize: "0.84rem" }} disabled={runBusy} onClick={() => runCode(false)}>
                        {runBusy ? "Running…" : "Run Code"}
                      </button>
                      
                    </div>

                    <MonacoCodeEditor
                      value={code}
                      language={language}
                      onChange={handleCodeChange}
                      onCursorChange={handleCursorChange}
                      errorLine={errorLine}
                      errorMessage={errorMessage}
                      height={340}
                    />

                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {isPreviewLanguage ? (
                        <LivePreviewFrame language={language} code={code} />
                      ) : (
                        <>
                          {inputSession ? (
                            <div className="interview-output-console" aria-live="polite">
                              <div className="interview-output-tabs"><span className="is-selected">Output</span></div>
                              <div className="interview-terminal-history" role="log" aria-label="Program input history">
                                {inputSession.answers.map((answer, index) => (
                                  <div className="interview-terminal-entry" key={`input-${index}`}>
                                    <span>{inputSession.prompts[index] || `Input ${index + 1}:`}{inputSession.prompts[index] && !/\s$/.test(inputSession.prompts[index]) ? " " : ""}{answer}</span>
                                  </div>
                                ))}
                                <form className="interview-terminal-entry is-current" onSubmit={continueInteractiveInput}>
                                  <span>{inputSession.prompts[inputSession.answers.length] || `Input ${inputSession.answers.length + 1}:`}{inputSession.prompts[inputSession.answers.length] && !/\s$/.test(inputSession.prompts[inputSession.answers.length]) ? " " : ""}</span>
                                  <input
                                    key={inputSession.answers.length}
                                    autoFocus
                                    value={inputValue}
                                    onChange={(event) => setInputValue(event.target.value)}
                                    placeholder="Type input and press Enter"
                                    aria-label={inputSession.prompts[inputSession.answers.length] || `Input ${inputSession.answers.length + 1}`}
                                  />
                                </form>
                              </div>
                              <div className="interview-output-input-tools">
                                <span>Press Enter to continue</span>
                                <button type="button" onClick={addInteractiveInput}>+ Add input</button>
                                <button type="button" onClick={() => setInputSession(null)}>Cancel</button>
                              </div>
                            </div>
                          ) : runBusy ? (
                            <div className="interview-output-console" role="status" aria-live="polite">
                              <div className="interview-output-tabs"><span className="is-selected">Output</span></div>
                              <div className="interview-running-state">Running...</div>
                            </div>
                          ) : !execOutput ? (
                            <div style={{ padding: 12, borderRadius: 8, border: "1px dashed var(--border, #cbd5e1)", color: "#64748b", fontSize: "0.85rem" }}>
                              Output will appear here after you click <strong>Run Code</strong>.
                            </div>
                          ) : (
                            <div className="interview-output-console">
                              <div className="interview-output-tabs"><span className="is-selected">Output</span></div>
                              <div className="interview-output-meta">
                                <span>Status: <strong>{execOutput.status}</strong></span>
                                <span>Time: {execOutput.time}s · Memory: {execOutput.memory} KB</span>
                              </div>
                              {execOutput.compile_output && <pre className="interview-output-error">{execOutput.compile_output}</pre>}
                              {execOutput.stderr && <pre className="interview-output-error">{execOutput.stderr}</pre>}
                              {execOutput.stdout && <pre className="interview-output-text">{execOutput.stdout}</pre>}
                              {!execOutput.compile_output && !execOutput.stderr && !execOutput.stdout && <pre className="interview-output-text">Program finished with no output.</pre>}
                            </div>
                          )}
                        </>
                      )}
                    </div>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export default InterviewRoom;
