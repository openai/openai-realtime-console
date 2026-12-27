// ToolPanel reuses the same session update across connections.
export function sendEvent(channel, message) {
  const { timestamp, ...event } = message;
  event.event_id = event.event_id || crypto.randomUUID();
  channel.send(JSON.stringify(event));

  return {
    ...event,
    timestamp: timestamp || new Date().toLocaleTimeString(),
  };
}
