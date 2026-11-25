import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EmptyState } from "../../components/Layout";

const blank = { technology: "", role: "", category: "", topic: "", marks: 1, question_text: "", options: [{label:"A",text:""},{label:"B",text:""},{label:"C",text:""},{label:"D",text:""}], correct_answer: "A", explanation: "" };
export function MyQuestionBank() {
 const [items,setItems]=useState([]),[form,setForm]=useState(blank),[editing,setEditing]=useState(""),[search,setSearch]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 async function load(){try{const p=new URLSearchParams();if(search)p.set("search",search);setItems(await api("/api/assessment/question-bank/mine?"+p));setError("")}catch(e){setError(e.message)}}
 useEffect(()=>{load()},[search]);
 function reset(){setForm(blank);setEditing("")}
 async function save(e){e.preventDefault();setBusy(true);setError("");try{await api(editing?"/api/assessment/question-bank/mine/"+editing:"/api/assessment/question-bank/mine",{method:editing?"PUT":"POST",body:JSON.stringify(form)});reset();await load()}catch(err){setError(err.message)}finally{setBusy(false)}}
 async function remove(q){if(!window.confirm("Delete this question from your question bank?"))return;try{await api("/api/assessment/question-bank/mine/"+q.id,{method:"DELETE"});await load()}catch(e){setError(e.message)}}
 function edit(q){setEditing(q.id);setForm({...blank,technology:q.technology||"",role:q.role||"",category:q.category||"",topic:q.topic||"",marks:q.marks||1,question_text:q.question_text||"",options:q.options||blank.options,correct_answer:q.correct_answer||"A",explanation:q.explanation||""});window.scrollTo({top:0,behavior:"smooth"})}
 return <section className="dashboard-page recruiter-form-page my-question-bank-page"><div className="page-heading"><div><span className="eyebrow">Recruiter Workspace</span><h1>My <em>Question Bank</em></h1><p className="muted page-intro">Create and manage your private MCQ library for assessments.</p></div></div>{error&&<div className="error-box" role="alert">{error}</div>}
 <form className="dashboard-panel question-bank-form" onSubmit={save}><div className="panel-heading"><h2>{editing?"Edit question":"Add a question"}</h2>{editing&&<button type="button" className="secondary-button" onClick={reset}>Cancel</button>}</div>
 <div className="form-grid">{[["technology","Technology"],["role","Role"],["category","Category"],["topic","Topic"]].map(([key,label])=><label key={key}>{label}<input required={key!=="role"} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>)}


 
 <label>Marks<input type="number" min="0.5" step="0.5" value={form.marks} onChange={e=>setForm({...form,marks:Number(e.target.value)})}/></label></div>
 <label>Question<textarea required value={form.question_text} onChange={e=>setForm({...form,question_text:e.target.value})}/></label><div className="form-grid">{form.options.map((o,i)=><label key={o.label}>Option {o.label}<input required value={o.text} onChange={e=>setForm({...form,options:form.options.map((x,j)=>i===j?{...x,text:e.target.value}:x)})}/></label>)}</div><div className="form-grid"><label>Correct answer<select value={form.correct_answer} onChange={e=>setForm({...form,correct_answer:e.target.value})}>{["A","B","C","D"].map(x=><option key={x}>{x}</option>)}</select></label><label>Explanation<textarea required value={form.explanation} onChange={e=>setForm({...form,explanation:e.target.value})}/></label></div><button className="primary-button" disabled={busy}>{busy?"Saving…":editing?"Save changes":"Add question"}</button></form>
 <div className="dashboard-panel">
    
    <div className="panel-heading"><h2>Your questions  ({items.length})</h2><input aria-label="Search your questions" placeholder="Search questions" value={search} onChange={e=>setSearch(e.target.value)}/></div>{items.length?<div className="data-list">
        {items.map(q=><article className="data-row" key={q.id}>
            
            <div className="row-main"><strong>{q.question_text}</strong><div className="muted">{[q.technology,q.role,q.category,q.topic,q.marks+" marks"].filter(Boolean).join(" · ")}</div><small>{(q.options||[]).map(o=>o.label+". "+o.text).join(" | ")} · Correct: {q.correct_answer}</small><p className="muted">{q.explanation}</p></div><div className="row-actions"><button className="secondary-button" onClick={()=>edit(q)}>Edit</button><button className="text-button danger-text" onClick={()=>remove(q)}>Delete</button></div></article>)}</div>:<EmptyState title="Your question bank is empty" text="Add a question above to start building your assessment library."/>}</div></section>
}
