import { useEffect, useRef, useState } from "react";

let monacoLoadPromise = null;

function loadMonaco() {
  if (window.monaco) return Promise.resolve(window.monaco);
  if (monacoLoadPromise) return monacoLoadPromise;

  monacoLoadPromise = new Promise((resolve, reject) => {
    const baseUrl = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.0/min/vs";
    const script = document.createElement("script");
    script.src = `${baseUrl}/loader.js`;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.onload = () => {
      if (!window.require) {
        reject(new Error("Monaco loader failed to initialize"));
        return;
      }
      window.require.config({ paths: { vs: baseUrl } });
      window.require(["vs/editor/editor.main"], () => {
        if (window.monaco) resolve(window.monaco);
        else reject(new Error("Monaco editor unavailable"));
      }, reject);
    };
    script.onerror = () => reject(new Error("Failed to load Monaco Editor"));
    document.head.appendChild(script);
  }).catch((err) => {
    monacoLoadPromise = null;
    throw err;
  });

  return monacoLoadPromise;
}

const MONACO_LANG_MAP = {
  python: "python",
  c: "c",
  cpp: "cpp",
  java: "java",
  javascript: "javascript",
  nodejs: "javascript",
  react: "javascript",
  typescript: "typescript",
  html: "html",
  css: "css",
  sql: "sql",
  php: "php",
};

export function MonacoCodeEditor({
  value,
  language = "python",
  onChange,
  onCursorChange,
  remoteCursor,
  remoteName = "Peer",
  errorLine = null,
  errorMessage = "",
  readOnly = false,
  height = "100%",
}) {
  const containerRef = useRef(null);
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const decorationsRef = useRef([]);
  const applyingRemoteRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState("");

  const onChangeRef = useRef(onChange);
  const onCursorRef = useRef(onCursorChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  useEffect(() => {
    onCursorRef.current = onCursorChange;
  }, [onCursorChange]);

  useEffect(() => {
    let disposed = false;
    loadMonaco()
      .then((monaco) => {
        if (disposed || !containerRef.current) return;
        monacoRef.current = monaco;

        const editor = monaco.editor.create(containerRef.current, {
          value: value || "",
          language: MONACO_LANG_MAP[language] || "plaintext",
          theme: "vs-dark",
          automaticLayout: true,
          fontSize: 14,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          tabSize: 2,
          wordWrap: "on",
          suggestOnTriggerCharacters: true,
          quickSuggestions: true,
          readOnly,
        });
        editorRef.current = editor;

        editor.onDidChangeModelContent(() => {
          if (applyingRemoteRef.current) return;
          onChangeRef.current?.(editor.getValue());
        });

        editor.onDidChangeCursorPosition((e) => {
          onCursorRef.current?.({
            lineNumber: e.position.lineNumber,
            column: e.position.column,
          });
        });

        setReady(true);
      })
      .catch((err) => {
        if (!disposed) setLoadError(err.message);
      });

    return () => {
      disposed = true;
      if (editorRef.current) {
        editorRef.current.dispose();
        editorRef.current = null;
      }
    };
  }, []);

  // Sync language changes
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const model = editor.getModel();
    if (model) {
      monaco.editor.setModelLanguage(model, MONACO_LANG_MAP[language] || "plaintext");
    }
  }, [language, ready]);

  // Sync external/remote code value
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.getValue() !== (value ?? "")) {
      const pos = editor.getPosition();
      applyingRemoteRef.current = true;
      editor.setValue(value ?? "");
      if (pos) editor.setPosition(pos);
      applyingRemoteRef.current = false;
    }
  }, [value, ready]);

  // Render remote cursor decoration
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    if (!remoteCursor?.lineNumber) {
      decorationsRef.current = editor.deltaDecorations(decorationsRef.current, []);
      return;
    }
    const line = Math.max(1, Number(remoteCursor.lineNumber));
    const col = Math.max(1, Number(remoteCursor.column || 1));
    decorationsRef.current = editor.deltaDecorations(decorationsRef.current, [
      {
        range: new monaco.Range(line, col, line, col + 1),
        options: {
          className: "remote-cursor-highlight",
          beforeContentClassName: "remote-cursor-caret",
          hoverMessage: { value: `${remoteName} (Ln ${line}, Col ${col})` },
        },
      },
    ]);
  }, [remoteCursor, remoteName, ready]);

  // Render compile/runtime error markers
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;
    const model = editor.getModel();
    if (!model) return;
    if (errorLine && errorMessage) {
      monaco.editor.setModelMarkers(model, "execution", [
        {
          startLineNumber: Number(errorLine),
          startColumn: 1,
          endLineNumber: Number(errorLine),
          endColumn: 120,
          message: errorMessage,
          severity: monaco.MarkerSeverity.Error,
        },
      ]);
    } else {
      monaco.editor.setModelMarkers(model, "execution", []);
    }
  }, [errorLine, errorMessage, ready]);

  if (loadError) {
    return (
      <textarea
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        readOnly={readOnly}
        style={{
          width: "100%",
          height: typeof height === "number" ? `${height}px` : height,
          minHeight: 300,
          background: "#1e1e1e",
          color: "#f8fafc",
          fontFamily: "monospace",
          fontSize: 14,
          padding: 12,
          borderRadius: 8,
          border: "1px solid #334155",
        }}
      />
    );
  }

  return (
    <div style={{ position: "relative", width: "100%", height, minHeight: 300 }}>
      <style>{`
        .remote-cursor-caret {
          border-left: 2px solid #f59e0b;
          margin-left: -1px;
        }
        .remote-cursor-highlight {
          background-color: rgba(245, 158, 11, 0.22);
        }
      `}</style>
      {!ready && (
        <div style={{ padding: 16, color: "#94a3b8", background: "#1e1e1e", borderRadius: 8 }}>
          Loading Monaco Editor…
        </div>
      )}
      <div ref={containerRef} style={{ width: "100%", height: "100%", minHeight: 300, borderRadius: 8, overflow: "hidden" }} />
    </div>
  );
}
