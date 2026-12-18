import type {
  TicketConversationMessage,
  TicketPerson,
  TicketTimelineItem,
  TicketTimelinePage,
} from "./ticket-types";

// Both pages are already ordered by the server, including ties and invalid dates.
// Keep the cursor belonging to the earliest retained item.
export function mergeTicketTimeline(
  previous: TicketTimelinePage | null,
  incoming: TicketTimelinePage,
  older: boolean,
): TicketTimelinePage {
  const retained = previous && (older || incoming.hasMore) ? previous : null;
  const first = older ? incoming : retained;
  const last = older ? retained : incoming;
  const entries = new Map<string, TicketTimelineItem>();
  const versions = new Map<string, TicketConversationMessage>();
  for (const page of [first, last]) {
    if (!page) continue;
    for (const item of page.items) {
      const message = item.message;
      if (message && message.version > (versions.get(message.id)?.version ?? 0)) {
        versions.set(message.id, message);
      }
      entries.set(item.key, item);
    }
  }
  // An edit can point at a message on another page. Update its body in place.
  const items = Array.from(entries.values(), (item) => {
    const latest = item.message && versions.get(item.message.id);
    return latest && latest !== item.message ? { ...item, message: latest } : item;
  });
  return { ...(first ?? incoming), items };
}

export function ticketInitials(person?: TicketPerson | null) {
  const name = (person?.name || person?.email || "").trim();
  const words = name.split(/\s+/);
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2))
    .toLocaleUpperCase("pt-BR") || "?";
}
