import { useEffect, useState } from "react";

import type {
  MaonoBasemapController,
  MaonoBasemapStyleOption,
} from "../../engine-adapter/basemap-controller";
import type { MapRuntimeMode } from "../../map-panel/types";
import "./maono-basemap-panel.css";

type MaonoBasemapPanelProps = {
  controller: MaonoBasemapController;
  mode: MapRuntimeMode;
};

function visualTone(style: MaonoBasemapStyleOption) {
  const id = style.id.toLocaleLowerCase();
  if (id.includes("night") || id.includes("dark")) return "dark";
  if (id.includes("light") || id.includes("positron")) return "light";
  if (id.includes("muted")) return "muted";
  return "custom";
}

function persistenceMessage(mode: MapRuntimeMode) {
  if (mode === "viewer") {
    return "No modo de visualização, a escolha vale somente para esta sessão e não altera o projeto salvo.";
  }

  if (mode === "create") {
    return "O mapa-base selecionado será incluído na configuração do novo mapa.";
  }

  return "A escolha entra nas alterações do mapa e será persistida quando você salvar o projeto.";
}

function BasemapPreview({ style }: { style: MaonoBasemapStyleOption }) {
  return (
    <span
      className="maono-basemap-panel__preview"
      data-basemap-tone={visualTone(style)}
      data-kepler-preview={style.previewUrl ? "true" : "false"}
      aria-hidden="true"
    >
      <i />
      <i />
      <i />
      {style.previewUrl ? (
        <img
          src={style.previewUrl}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
    </span>
  );
}

export default function MaonoBasemapPanel({
  controller,
  mode,
}: MaonoBasemapPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const pending = controller.styles.find(style => style.id === controller.pendingId);
  const failed = controller.styles.find(style => style.id === controller.failedId);
  function choose(id: string) {
    const result = controller.selectStyle(id);
    setError(result.ok ? null : result.reason);
  }

  useEffect(() => {
    setError(null);
  }, [controller.currentStyleId]);

  return (
    <aside
      id="maono-basemap-panel"
      className="maono-basemap-panel"
      aria-label="Mapa base"
    >
      <header className="maono-basemap-panel__header">
        <div>
          <span>Visual do mapa</span>
          <h2>Mapa base</h2>
        </div>
        <p role="status">
          {pending ? `Carregando ${pending.label}…` : (
            <>
              <span className="maono-basemap-panel__intro">Troque o fundo cartográfico sem alterar suas camadas, filtros ou análises.</span>
              <span className="maono-basemap-panel__touch">Para ampliar o mapa, feche o painel e use dois dedos sobre o mapa.</span>
            </>
          )}
        </p>
      </header>

      <div
        className="maono-basemap-panel__styles"
        role="radiogroup"
        aria-label="Estilos disponíveis de mapa base"
        aria-busy={controller.loading || Boolean(pending)}
      >
        {controller.loading ? (
          <div className="maono-basemap-panel__state" role="status">
            Carregando mapas base…
          </div>
        ) : controller.styles.length ? (
          controller.styles.map((style) => (
            <button
              key={style.id}
              type="button"
              className={[
                "maono-basemap-panel__option",
                style.selected ? "is-selected" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              role="radio"
              data-basemap-id={style.id}
              aria-busy={pending === style}
              aria-checked={style.selected}
              onClick={() => choose(style.id)}
            >
              <BasemapPreview style={style} />
              <span className="maono-basemap-panel__option-copy">
                <strong>{style.label}</strong>
                <small>
                  {pending === style ? "Carregando…" : style.source === "default"
                    ? "Mapa base padrão"
                    : "Mapa base personalizado"}
                </small>
              </span>
              <span
                className="maono-basemap-panel__selection"
                aria-hidden="true"
              >
                {pending === style ? "…" : style.selected ? "✓" : ""}
              </span>
            </button>
          ))
        ) : (
          <div className="maono-basemap-panel__state" role="status">
            Nenhum mapa base está disponível neste momento.
          </div>
        )}
      </div>

      {error || failed ? (
        <div className="maono-basemap-panel__error" role="alert">
          {error ?? `Não foi possível carregar ${failed?.label}.`}
          {failed && (
            <button type="button" onClick={() => choose(failed.id)}>Tentar novamente</button>
          )}
        </div>
      ) : (
        <footer className="maono-basemap-panel__footer">
          <span aria-hidden="true">i</span>
          <p>{persistenceMessage(mode)}</p>
        </footer>
      )}
    </aside>
  );
}
