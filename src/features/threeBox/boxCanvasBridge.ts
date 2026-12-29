type Receiver = (path: string) => Promise<boolean>;
let receiver: Receiver | undefined;

export function registerBoxMediaReceiver(next: Receiver) {
  receiver = next;
  return () => { if (receiver === next) receiver = undefined; };
}

export function sendBoxMedia(path: string): Promise<boolean> {
  return receiver?.(path) ?? Promise.resolve(false);
}
