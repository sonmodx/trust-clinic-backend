import { EventEmitter } from "events";

const realtimeEvents = new EventEmitter();

realtimeEvents.setMaxListeners(0);

export function publishStaffEvent(event, data) {
  realtimeEvents.emit("staff-event", {
    event,
    data,
    timestamp: new Date().toISOString(),
  });
}

export function subscribeStaffEvents(callback) {
  realtimeEvents.on("staff-event", callback);

  return () => {
    realtimeEvents.off("staff-event", callback);
  };
}
