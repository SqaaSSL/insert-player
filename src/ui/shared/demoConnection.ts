/** Whether the home may download the live demo (tens of megabytes of
 * sprites) before the visitor asks for it. Desktops always may; a phone only
 * when the browser reports an unmetered link. Browsers without the Network
 * Information API (Safari) count as metered, so iPhones get the video loop
 * and the engine loads on the coin. */
export interface DemoConnectionHint {
  type?: string;
  saveData?: boolean;
}

export function connectionAllowsLiveDemo(touch: boolean, connection: DemoConnectionHint | null | undefined): boolean {
  if (!touch) return true;
  if (!connection || connection.saveData) return false;
  return connection.type === 'wifi' || connection.type === 'ethernet';
}

export function readConnectionHint(): DemoConnectionHint | null {
  if (typeof navigator === 'undefined') return null;
  const connection = (navigator as Navigator & { connection?: DemoConnectionHint }).connection;
  return connection ?? null;
}
