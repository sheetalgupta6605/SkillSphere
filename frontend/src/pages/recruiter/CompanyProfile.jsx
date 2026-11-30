import { useEffect, useState } from "react";
import { API_URL, api } from "../../lib/api";

const blank = {
  company_name: "", website: "", industry: "", company_size: "", location: "",
  description: "", founded_year: "", company_email: "", contact_number: "",
  social_links: { linkedin: "", facebook: "", instagram: "", x: "" }, logo_url: "",
};
const imageUrl = path => path?.startsWith("/") ? `${API_URL}${path}` : path;
const formValues = company => ({
  ...blank, ...(company || {}), founded_year: company?.founded_year || "",
  social_links: { ...blank.social_links, ...(company?.social_links || {}) },
});

export function Company() {
  const [companies, setCompanies] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(blank);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");

  async function loadCompanies() {
    try {
      setCompanies(await api("/api/companies"));
      setError("");
    } catch (err) {
      setError(err.message);
      setCompanies([]);
    }
  }

  useEffect(() => { loadCompanies(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  function beginAdd() {
    setEditingId("new");
    setForm(formValues());
    setFile(null);
    setPreview("");
    setError("");
    setMessage("");
  }

  function beginEdit(company) {
    setEditingId(company.id);
    setForm(formValues(company));
    setFile(null);
    setPreview("");
    setError("");
    setMessage("");
  }

  function cancelEdit() {
    setEditingId(null);
    setFile(null);
    setPreview("");
    setError("");
  }

  function update(key, value) {
    setForm(current => ({ ...current, [key]: value }));
  }

  function chooseLogo(event) {
    const selected = event.target.files?.[0];
    setError("");
    setMessage("");
    if (!selected) return;
    if (!/^image\/(png|jpeg|webp)$/.test(selected.type) || selected.size > 2 * 1024 * 1024) {
      setFile(null);
      setPreview("");
      event.target.value = "";
      setError("Choose a PNG, JPEG, or WebP image up to 2 MB.");
      return;
    }
    if (preview) URL.revokeObjectURL(preview);
    setFile(selected);
    setPreview(URL.createObjectURL(selected));
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const payload = {
        ...form,
        founded_year: form.founded_year ? Number(form.founded_year) : null,
        social_links: Object.fromEntries(Object.entries(form.social_links).filter(([, value]) => value.trim())),
      };
      const saved = editingId === "new"
        ? await api("/api/companies", { method: "POST", body: JSON.stringify(payload) })
        : await api(`/api/companies/${editingId}`, { method: "PUT", body: JSON.stringify(payload) });
      if (editingId === "new") setEditingId(saved.id);
      if (file) {
        const data = new FormData();
        data.append("file", file);
        await api(`/api/companies/${saved.id}/logo`, { method: "POST", body: data });
      }
      await loadCompanies();
      setEditingId(null);
      setFile(null);
      setPreview("");
      setMessage(`${saved.company_name} profile saved. It is active and can be selected for job postings.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function changeStatus(company) {
    const nextStatus = company.status === "paused" ? "active" : "paused";
    setBusyId(company.id);
    setError("");
    setMessage("");
    try {
      await api(`/api/companies/${company.id}/status`, { method: "PATCH", body: JSON.stringify({ status: nextStatus }) });
      await loadCompanies();
      setMessage(`${company.company_name} is now ${nextStatus}. Existing jobs remain linked to it.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId("");
    }
  }

  if (companies === null) return <section className="dashboard-page"><p className="loading">Loading company profiles…</p></section>;
  const selectedCompany = editingId && editingId !== "new" ? companies.find(company => company.id === editingId) : null;

  return <section className="dashboard-page recruiter-form-page company-profiles-page">
    <div className="company-profiles-heading">
      <div><span className="eyebrow">Recruiter workspace</span><h1>Company <em>profiles.</em></h1><p className="muted page-intro">Manage your companies independently and choose an active profile for every job.</p></div>
      {!editingId && <button className="primary-button" onClick={beginAdd}>＋ Add New Company Profile</button>}
    </div>
    {error && <div className="error-box" role="alert">{error}</div>}
    {message && <div className="success-box" role="status">{message}</div>}

    {editingId ? <form className="profile-form company-profile-form" onSubmit={save}>
      <div className="company-editor-heading"><div><span className="eyebrow">{editingId === "new" ? "New company" : "Edit company"}</span><h2>{editingId === "new" ? "Add a company profile" : form.company_name}</h2></div><button type="button" className="secondary-button" onClick={cancelEdit}>Cancel</button></div>
      <section className="company-logo-editor"><div className="company-logo-preview">{preview || form.logo_url ? <img src={preview || imageUrl(form.logo_url)} alt="Company logo preview"/> : <span>{form.company_name?.[0] || "＋"}</span>}</div><div><strong>Company logo</strong><p className="muted">PNG, JPEG, or WebP · maximum 2 MB.</p><label className="secondary-button logo-file-label">Choose logo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={chooseLogo}/></label></div></section>
      <div className="form-grid"><label>Company name *<input required maxLength="160" value={form.company_name || ""} onChange={e => update("company_name", e.target.value)}/></label><label>Website<input type="url" maxLength="300" placeholder="https://company.com" value={form.website || ""} onChange={e => update("website", e.target.value)}/></label><label>Industry<input maxLength="120" value={form.industry || ""} onChange={e => update("industry", e.target.value)}/></label><label>Company size<select value={form.company_size || ""} onChange={e => update("company_size", e.target.value)}><option value="">Select company size</option><option>1–10 employees</option><option>11–50 employees</option><option>51–200 employees</option><option>201–500 employees</option><option>501–1,000 employees</option><option>1,001+ employees</option></select></label><label>Company location<input maxLength="160" value={form.location || ""} onChange={e => update("location", e.target.value)}/></label><label>Founded year<input type="number" min="1800" max={new Date().getFullYear()} value={form.founded_year || ""} onChange={e => update("founded_year", e.target.value)}/></label><label>Company email<input type="email" maxLength="254" value={form.company_email || ""} onChange={e => update("company_email", e.target.value)}/></label><label>Contact number<input type="tel" maxLength="40" value={form.contact_number || ""} onChange={e => update("contact_number", e.target.value)}/></label></div>
      <label>Company description<textarea rows="6" maxLength="5000" value={form.description || ""} onChange={e => update("description", e.target.value)}/></label>
      <div className="company-social-section"><h3>Social links</h3><div className="form-grid">{["linkedin", "facebook", "instagram", "x"].map(key => <label key={key}>{key === "x" ? "X / Twitter" : key[0].toUpperCase() + key.slice(1)}<input type="url" placeholder="https://" value={form.social_links?.[key] || ""} onChange={e => setForm(current => ({ ...current, social_links: { ...current.social_links, [key]: e.target.value } }))}/></label>)}</div></div>
      <button className="primary-button" disabled={saving}>{saving ? "Saving company profile…" : "Save company profile →"}</button>
    </form> : companies.length ? <div className="company-profile-grid">{companies.map(company => <article className="company-profile-card" key={company.id}>
      <div className="company-card-heading"><div className="company-card-logo">{company.logo_url ? <img src={imageUrl(company.logo_url)} alt=""/> : <span>{company.company_name?.[0] || "C"}</span>}</div><span className={`status-badge status-${company.status || "active"}`}>{company.status === "paused" ? "Paused" : "Active"}</span></div>
      <h2>{company.company_name}</h2><p className="muted">{[company.industry, company.location].filter(Boolean).join(" · ") || "Industry and location not provided"}</p>
      <div className="company-card-facts"><span><strong>Website</strong>{company.website || "Not provided"}</span><span><strong>Company size</strong>{company.company_size || "Not provided"}</span><span><strong>Contact</strong>{company.company_email || company.contact_number || "Not provided"}</span></div>
      <details className="company-card-details"><summary>View profile details</summary><p>{company.description || "No company description provided."}</p>{company.founded_year && <p>Founded {company.founded_year}</p>}<div>{Object.entries(company.social_links || {}).filter(([, value]) => value).map(([name, value]) => <a key={name} href={value} target="_blank" rel="noreferrer">{name === "x" ? "X / Twitter" : name}</a>)}</div></details>
      <div className="company-card-actions"><button className="secondary-button" onClick={() => beginEdit(company)}>Edit profile</button><button className={company.status === "paused" ? "primary-button" : "secondary-button"} disabled={busyId === company.id} onClick={() => changeStatus(company)}>{busyId === company.id ? "Updating…" : company.status === "paused" ? "Activate" : "Pause"}</button></div>
    </article>)}</div> : <div className="empty-state"><div className="empty-icon">◇</div><h3>No company profiles yet</h3><p>Add your first profile, then select it when you post a job.</p><button className="primary-button" onClick={beginAdd}>Add New Company Profile</button></div>}
    {selectedCompany && <span className="sr-only">Editing {selectedCompany.company_name}</span>}
  </section>;
}

export default Company;
