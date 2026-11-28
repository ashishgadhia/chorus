// Invites: pending with expiry, expired, cancelled. Resend lives on the agent; cancel is here (creator).
import { useState } from "react";
import { api, useResource, fmt, type Me, type InviteView } from "../api";
import { Icon, Avatar } from "../icons";
import { Help } from "../help";

export function Invites({ me }: { me: Me }) {
  const invites = useResource<InviteView[]>("/invites", 20000);
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="ch-view">
      <div className="ch-head"><div className="title"><p className="kicker"><Icon name="invite" size={14} />Not yet registered</p><h1>Invites<Help k="invites" /></h1></div></div>
      {invites.error && <p className="err">{invites.error}</p>}
      <div className="ch-table-wrap"><table className="ch-table">
        <thead><tr><th>Agent</th><th>Status<Help k="invite-status" /></th><th>Issued</th><th>Expires</th><th></th></tr></thead>
        <tbody>
          {invites.data?.map((i) => (
            <tr key={i.id}>
              <td><span className="who"><Avatar name={i.agent} kind="agent" size={24} /><strong>{i.agent}</strong></span></td>
              <td><span className={`pill inv-${i.status}`}><Icon name={i.status === "pending" ? "clock" : "revoke"} size={11} />{i.status}</span></td>
              <td className="muted">{fmt(i.issuedAt)}</td>
              <td className="muted">{fmt(i.expiresAt)}</td>
              <td>{me.creator && i.status === "pending" && <button className="link" onClick={async () => { setErr(null); try { await api("POST", `/invites/${i.id}/cancel`); await invites.reload(); } catch (e) { setErr((e as Error).message); } }}>Cancel</button>}</td>
            </tr>
          ))}
          {invites.data && !invites.data.length && <tr><td colSpan={5}><div className="ch-empty"><span className="glyph"><Icon name="invite" size={22} /></span><strong>No open invites.</strong><span>Every agent on the bench has registered.</span></div></td></tr>}
        </tbody>
      </table></div>
      <p className="muted small">To send a fresh link, open the agent on the Agents view and choose Resend invite (not yet registered) or Re-key (registered, token lost or revoked).</p>
      {err && <p className="err">{err}</p>}
    </section>
  );
}
