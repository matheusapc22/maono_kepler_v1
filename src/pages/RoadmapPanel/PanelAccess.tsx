import { useLayoutEffect, useState } from "react";
import { MaonoSelect } from "../../components/selection/MaonoSelect";
import { endpoint, read } from "./access";

type Member = { membership: number; userId: number; name: string; granted: number; version: number };
const url = "/api/admin/roadmap-panel-access";

export default function PanelAccess() {
  const [org, select] = useState("");
  const [choices, set] = useState<{ org: number; organization: string }[]>([]);
  const [error, fail] = useState(false);
  useLayoutEffect(() => {
    const controller = new AbortController();
    read<{ organizations: typeof choices }>(endpoint(true), controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) set(data.organizations);
      })
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, []);
  return (
    <section className="rm-panel">
      <h2>Acessos à consulta consolidada</h2>
      <p>
        A concessão permite consulta nesta organização. Edição e decisão de horizonte dependem de autorizações
        próprias.
      </p>
      {error ? (
        <p role="alert">Não foi possível carregar as organizações.</p>
      ) : (
        <label>
          Organização
          <MaonoSelect value={org} onChange={(e) => select(e.target.value)}>
            <option value="">Selecione</option>
            {choices.map((o) => (
              <option key={o.org} value={o.org}>
                {o.organization}
              </option>
            ))}
          </MaonoSelect>
        </label>
      )}
      {org && <Members key={org} org={org} />}
    </section>
  );
}

function Members({ org }: { org: string }) {
  const [members, set] = useState<Member[]>([]);
  const [revision, reload] = useState(0);
  const [busy, lock] = useState(true);
  const [error, fail] = useState("");
  useLayoutEffect(() => {
    const controller = new AbortController();
    read<{ members: Member[] }>(url + "?org=" + org, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          set(data.members);
          lock(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          set([]);
          fail("Acessos indisponíveis.");
        }
      });
    return () => controller.abort();
  }, [org, revision]);
  async function change(m: Member) {
    lock(true);
    fail("");
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Maono-Strategy": "1" },
        body: JSON.stringify({
          org,
          userId: m.userId,
          membership: m.membership,
          version: m.version,
          action: m.granted ? "revoke" : "grant",
        }),
      });
      if (!response.ok) throw new Error();
    } catch {
      fail("Alteração não confirmada. Confira a lista atualizada.");
    }
    reload((n) => n + 1);
  }
  return (
    <>
      <h3>Admins vinculados</h3>
      {error && <p role="alert">{error}</p>}
      {!busy && !members.length && <p>Nenhum Admin elegível.</p>}
      {members.map((m) => (
        <article key={m.membership}>
          <strong>
            {m.name} · #{m.userId}
          </strong>
          <button disabled={busy} onClick={() => void change(m)}>
            {m.granted ? "Revogar consulta" : "Conceder consulta"}
          </button>
        </article>
      ))}
    </>
  );
}
