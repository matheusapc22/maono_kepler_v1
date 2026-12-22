// The event target can be the document or a control outside the region.
// Cover table rows and the separate map popover, including a selection
// spanning a portal when keyboard focus is elsewhere.
export function protectSectorSelection(region:HTMLElement, notify:()=>void) {
  const doc = region.ownerDocument;
  const events = ["copy","cut","dragstart"];
  function prevent(event:Event) {
    const sel = doc.getSelection();
    let touches = event.composedPath().includes(region);
    for (let i=0; !touches && sel && i<sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      touches = !range.collapsed && range.intersectsNode(region);
    }
    if (!touches) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    notify();
  }
  // Node 22's EventTarget needs the options form to remove a capturing listener.
  const options = { capture: true };
  for (const name of events) doc.addEventListener(name,prevent,options);
  return () => {
    for (const name of events) doc.removeEventListener(name,prevent,options);
  };
}
