import { useState } from "react";
import { api } from "../../lib/api";

export function ResetPassword({ onNavigate }) {
  const token = new URLSearchParams(window.location.search).get("token") || "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [complete, setComplete] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      await api("/api/auth/reset-password", {
        method: "POST",
        body: { token, password, confirm_password: confirmPassword },
      });
      setComplete(true);
    } catch (err) {
      setError(err.message || "This reset link could not be used. Request a new one.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="auth-page"><div className="auth-panel">
    <span className="eyebrow">Password recovery</span>
    <h1>{complete ? "Password updated." : "Choose a new password."}</h1>
    <p className="muted">{complete ? "Your SkillSphere password has been reset. Sign in with your new password." : "Use at least 8 characters, including a letter and a number."}</p>
    {complete ? <button className="primary-button full" onClick={() => onNavigate("login")}>Go to sign in →</button> : !token ? <>
      <div className="error-box" role="alert">This reset link is incomplete. Request a new password reset email.</div>
      <button className="primary-button full" onClick={() => onNavigate("login")}>Back to sign in</button>
    </> : <form onSubmit={submit}>
      <label>New password<input required minLength="8" maxLength="72" pattern="(?=.*[A-Za-z])(?=.*[0-9]).{8,}" title="Use at least 8 characters, including a letter and a number." autoComplete="new-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
      <label>Confirm new password<input required minLength="8" maxLength="72" autoComplete="new-password" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} /></label>
      {error && <div className="error-box" role="alert">{error}</div>}
      <button className="primary-button full" disabled={busy}>{busy ? "Updating…" : "Reset password →"}</button>
    </form>}
  </div></section>;
}
