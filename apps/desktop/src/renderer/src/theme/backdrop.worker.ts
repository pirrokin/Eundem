/** Worker du fond « pochette floue » : reçoit une BackdropRequest, renvoie une BackdropResult (blob WebP). */
import { processBackdrop, type BackdropRequest, type BackdropResult } from './backdrop-process';

interface WorkerScope {
  onmessage: ((e: MessageEvent<BackdropRequest>) => void) | null;
  postMessage(message: BackdropResult): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (e) => {
  void processBackdrop(e.data).then((result) => scope.postMessage(result));
};
