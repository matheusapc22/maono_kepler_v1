import { useId, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { UniversalLoader } from "../../../../components/loading";
import "./map-save-progress.css";

export default function MapSaveProgress() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const labelId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  // Keep the indicator outside both the hidden controller and the map capture.
  return createPortal(
    <dialog
      ref={dialogRef}
      className="maono-map-save-progress"
      data-maono-no-preview="true"
      aria-labelledby={labelId}
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => event.preventDefault()}
    >
      <UniversalLoader size="page" accessibleLabel="" aria-hidden="true" />
      <span id={labelId}>Salvando...</span>
    </dialog>,
    document.body,
  );
}
