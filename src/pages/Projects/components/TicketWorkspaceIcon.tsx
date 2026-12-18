const paths = {
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v6m0-10v.3",
  tag: "M3 3h9l10 10-9 9L3 12ZM7 7h.2",
  attachment: "m20.5 10.5-9.3 9.3a5.65 5.65 0 1 1-8-8l9-9a4 4 0 1 1 5.65 5.65L9 17.3a2.2 2.2 0 1 1-3.12-3.1L14 6",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 3",
  changes: "M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM5 16v-2c0-4 7-2 7-6 0 4 7 2 7 6v2",
  chevrons: "m5 5 7 7-7 7m8-14 7 7-7 7",
  edit: "M16 4 4 16l-1 5 5-1L20 8a2.83 2.83 0 0 0-4-4Zm-1 1 4 4",
  reply: "M3 20V6q0-3 3-3h12q3 0 3 3v8q0 3-3 3H7Zm5-10h.3m3.7 0h.3m3.7 0h.3",
  note: "M5 2h10l4 4v16H5ZM14 2v5h5M8 11h8m-8 4h8",
  layers: "m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5",
  screen: "M4 3h16v13H4ZM2 20h20M9 16l-1 4m7-4 1 4",
  people: "M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Zm-11 12v-2a5 5 0 0 1 5-4h5a5 5 0 0 1 5 4v2Zm14-15a3.4 3.4 0 0 1 0 6m2 3a5 5 0 0 1 4 4v2",
  bolt: "M14 2 4 14h7l-1 8 10-12h-7Z",
  flag: "M5 22V4q4-3 8 0t7 0v10q-3 3-7 0t-8 0",
  more: "M5 12a.8.8 0 1 1 0 .1M12 12a.8.8 0 1 1 0 .1M19 12a.8.8 0 1 1 0 .1",
  building: "M3 22V6l11-4v20M9 6v1m0 3v1m0 3v1m0 3v4M14 9h7v13H3m15-9v1m0 3v1",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-2q0-5 8-5t8 5v2",
  back: "M21 12H3m8-8-8 8 8 8",
  close: "M5 5 19 19M19 5 5 19",
  check: "M4 12l5 5L20 6",
  sliders: "M3 6h4m4 0h10M3 12h11m4 0h3M3 18h5m4 0h9M7 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0Zm7 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0Zm-6 6a2 2 0 1 1 4 0 2 2 0 1 1-4 0Z",
  calendar: "M3 5h18v16H3ZM8 2v6m8-6v6M3 10h18",
  download: "M12 3v12m-5-5 5 5 5-5M3 15v6h18v-6",
  eye: "M2 12Q12-4 22 12 12 28 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  refresh: "M21 4v6h-6M3 20v-6h6M3 10a9 9 0 0 1 17-2l1 2M3 14l1 2a9 9 0 0 0 17-2",
  right: "m9 5 7 7-7 7",
  file: "M5 2h9l5 5v15H5ZM14 2v6h5",
};

export function TicketWorkspaceIcon({ name, size = 20 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={size} height={size}
    fill="none" stroke="currentColor" strokeWidth={1.55} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
