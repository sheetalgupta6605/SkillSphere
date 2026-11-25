import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";

const suggestions = ["What is the status of my applications?", "How can I improve my profile?", "How do I manage my resume?"];

export function CandidateAssistant() {
  const [open, setOpen] = useState(false);
  const [conversationId, setConversationId] = useState(() => {
    const existing = localStorage.getItem("skillsphere_candidate_chat_id");
    if (existing) return existing;
    const created = crypto.randomUUID();
    localStorage.setItem("skillsphere_candidate_chat_id", created);
    return created;
  });
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scrollRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    api(`/api/candidate-assistant/history?conversation_id=${encodeURIComponent(conversationId)}`)
      .then(value => { if (active) setMessages(value.messages || []); })
      .catch(err => { if (active) setError(err.message || "Chat history could not be loaded."); });
    return () => { active = false; };
  }, [open, conversationId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  async function send(value = draft) {
    const message = value.trim();
    if (!message || busy) return;
    setDraft(""); setError(""); setBusy(true);
    setMessages(current => [...current, { role: "user", content: message, created_at: new Date().toISOString() }]);
    try {
      const response = await api("/api/candidate-assistant/chat", {
        method: "POST",
        body: JSON.stringify({ message, conversation_id: conversationId }),
      });
      if (response.conversation_id && response.conversation_id !== conversationId) {
        setConversationId(response.conversation_id);
        localStorage.setItem("skillsphere_candidate_chat_id", response.conversation_id);
      }
      setMessages(current => [...current, { role: "assistant", content: response.answer, created_at: response.created_at }]);
    } catch (err) {
      setError(err.message || "The assistant could not respond. Please try again.");
    } finally { setBusy(false); }
  }

  function newConversation() {
    const next = crypto.randomUUID();
    localStorage.setItem("skillsphere_candidate_chat_id", next);
    setMessages([]); setError(""); setConversationId(next);
  }

  return <div className="candidate-assistant-root">
    {open && <section className="candidate-assistant-panel" aria-label="SkillSphere candidate assistant">
      <header className="candidate-assistant-header"><div><span className="assistant-avatar">✦</span><span><strong>SkillSphere assistant</strong><small>Career and account help</small></span></div><div className="candidate-assistant-tools"><button type="button" aria-label="Start new chat" title="New chat" onClick={newConversation}>＋</button><button type="button" aria-label="Close assistant" onClick={() => setOpen(false)}>×</button></div></header>
      <div className="candidate-assistant-messages" ref={scrollRef} aria-live="polite">
        {!messages.length && <div className="candidate-assistant-welcome"><strong>How can I help?</strong><p>Ask about your own applications, profile, resume, jobs, or assessments.</p><div>{suggestions.map(question => <button key={question} type="button" disabled={busy} onClick={() => send(question)}>{question}</button>)}</div></div>}
        {messages.map((item, index) => <article key={`${item.created_at || index}-${index}`} className={`assistant-message ${item.role === "user" ? "assistant-message-user" : "assistant-message-ai"}`}><p>{item.content}</p><time>{item.created_at ? new Date(item.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}</time></article>)}
        {busy && <div className="assistant-typing" role="status">Thinking…</div>}
      </div>
      {error && <div className="assistant-error" role="alert">{error}</div>}
      <form className="candidate-assistant-compose" onSubmit={event => { event.preventDefault(); send(); }}><textarea value={draft} maxLength={2000} rows={1} placeholder="Ask SkillSphere…" aria-label="Message the SkillSphere assistant" onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(); } }}/><button className="primary-button" type="submit" disabled={busy || !draft.trim()}>{busy ? "…" : "Send"}</button></form>
    </section>}
    <button className={`candidate-assistant-launcher ${open ? "is-open" : ""}`} type="button" aria-expanded={open} aria-label={open ? "Close SkillSphere assistant" : "Open SkillSphere assistant"} onClick={() => setOpen(value => !value)}><span aria-hidden="true">{open ? "×" : "✦"}</span>{!open && <span>Ask SkillSphere</span>}</button>
  </div>;
}
