import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";

export function AdminQuestionBank() {
 const [rows,setRows]=useState(null),[search,setSearch]=useState(""),[topic,setTopic]=useState(""),[error,setError]=useState("");
 useEffect(()=>{let live=true;api("/api/admin/question-bank/questions?limit=500"+(topic?"&topic="+encodeURIComponent(topic):"")).then(data=>{if(live)setRows(data)}).catch(e=>{if(live){setRows([]);setError(e.message)}});return()=>{live=false}},[topic]);
 const filtered=(rows||[]).filter(q=>!search||[q.question_text,q.topic,q.subtopic,q.difficulty].some(v=>String(v||"").toLowerCase().includes(search.toLowerCase())));
 const topics=[...new Set((rows||[]).map(q=>q.topic))].filter(Boolean);
 return <section className="dashboard-page admin-management-page"><span className="eyebrow">Platform data</span><h1>Central Question Bank</h1><p className="muted">Read-only inventory of published question bank records.</p><div className="management-toolbar"><label>Search questions<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search questions"/></label><label>Topic<select value={topic} onChange={e=>setTopic(e.target.value)}><option value="">All topics</option>{topics.map(t=><option key={t}>{t}</option>)}</select></label></div>{error&&<div className="error-box">{error}</div>}{rows===null?<p className="loading">Loading questions…</p>:filtered.length?<div className="management-list">{filtered.map(q=><article className="management-card" key={q.id}><div className="management-card-top"><div><h2>{q.question_text}</h2><p className="muted">{q.topic} · {q.subtopic} · {q.difficulty} · {q.marks} marks</p></div><span className="status-badge">{q.is_active?"Active":"Inactive"}</span></div><div className="form-grid">{(q.options||[]).map(o=><p key={o.label}><strong>{o.label}.</strong> {o.text}</p>)}</div><p><strong>Correct answer:</strong> {q.correct_answer}</p><p className="muted">{q.explanation}</p></article>)}</div>:<EmptyState title="No questions found" text="No central question bank entries match these filters."/>}</section>
}
export default AdminQuestionBank;