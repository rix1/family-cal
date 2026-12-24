import { HttpError } from "fresh";
import type { Viewer } from "./model.ts";
import type { Store } from "./store.ts";
import { sessionViewer } from "./viewer_auth.ts";

/** The signed-in member if they are an admin, otherwise null. */
export async function adminViewer(request: Request, store: Store): Promise<Viewer | null> {
  const viewer = await sessionViewer(request, store);
  return viewer?.isAdmin ? viewer : null;
}

export function adminDenied(): never {
  throw new HttpError(404, "This page is for administrators. Sign in as one to open it.");
}
