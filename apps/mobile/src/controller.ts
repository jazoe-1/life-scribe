import { createVault } from '@life/platform';
import { BookController } from '@life/sync';

let controller: Promise<BookController> | undefined;
let foreground: Promise<BookController> | undefined;
export function getBookController(): Promise<BookController> {
  if (!controller) {
    controller = (async () => {
      const instance = new BookController(await createVault());
      await instance.initialize({ recoverCaptures: false });
      return instance;
    })().catch((error: unknown) => {
      controller = undefined;
      throw error;
    });
  }
  return controller;
}
export function openForegroundController(): Promise<BookController> {
  foreground ??= getBookController()
    .then(async (instance) => {
      await instance.refreshFromVault();
      await instance.recoverCapturesAtStartup();
      return instance;
    })
    .catch((error: unknown) => {
      foreground = undefined;
      throw error;
    });
  return foreground;
}
