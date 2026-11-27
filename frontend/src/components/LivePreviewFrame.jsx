import { useEffect, useMemo, useState } from "react";

export function LivePreviewFrame({ language, code }) {
  const [logs, setLogs] = useState([]);

  useEffect(() => {
    function onMessage(event) {
      if (event.data?.source === "skillsphere-preview") {
        setLogs((prev) => [...prev.slice(-24), event.data]);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    setLogs([]);
  }, [code, language]);

  const srcDoc = useMemo(() => {
    const bridge = `<script>
      (function(){
        const send = (level, args) => {
          try {
            parent.postMessage({ source: "skillsphere-preview", level, text: args.map(a => typeof a === "object" ? JSON.stringify(a) : String(a)).join(" ") }, "*");
          } catch(e) {}
        };
        const origLog = console.log, origErr = console.error;
        console.log = (...a) => { send("log", a); origLog.apply(console, a); };
        console.error = (...a) => { send("error", a); origErr.apply(console, a); };
        window.onerror = (msg, src, line) => { send("error", [msg + " (Line " + line + ")"]); };
      })();
    <\/script>`;

    if (language === "css") {
      return `<!DOCTYPE html><html><head><style>${code || ""}</style>${bridge}</head><body><div class="preview-box"><h2>CSS Live Preview</h2><p>Edit CSS in the editor to style this preview.</p><button>Sample Button</button></div></body></html>`;
    }

    if (language === "react") {
      return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <style>body{font-family:system-ui,sans-serif;padding:16px;margin:0;background:#fff;color:#0f172a;}</style>
  ${bridge}
  <script crossorigin src="https://unpkg.com/react@18/umd/react.development.js"><\/script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.development.js"><\/script>
  <script src="https://unpkg.com/@babel/standalone/babel.min.js"><\/script>
</head>
<body>
  <div id="root"></div>
  <script type="text/babel">
    try {
      ${code || "function App(){ return <h3>Edit React JSX in the editor</h3>; }"}
      const rootEl = document.getElementById("root");
      if (typeof App !== "undefined") {
        ReactDOM.createRoot(rootEl).render(<App />);
      }
    } catch (err) {
      console.error(err.message || String(err));
    }
  <\/script>
</body>
</html>`;
    }

    return `<!DOCTYPE html><html><head>${bridge}</head><body>${code || ""}</body></html>`;
  }, [language, code]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <iframe
        title="Live Web Preview"
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        style={{
          width: "100%",
          height: 260,
          border: "1px solid var(--border, #cbd5e1)",
          borderRadius: 8,
          background: "#fff",
        }}
      />
      {logs.length > 0 && (
        <div style={{ background: "#0f172a", color: "#e2e8f0", padding: 8, borderRadius: 6, fontFamily: "monospace", fontSize: 12, maxHeight: 110, overflowY: "auto" }}>
          {logs.map((l, idx) => (
            <div key={idx} style={{ color: l.level === "error" ? "#f87171" : "#93c5fd" }}>
              [{l.level}] {l.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
