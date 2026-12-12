export interface ImmichPhoto {
  /** Asset URL of the preview image. */
  url: string;
  /** The year the photo is from. */
  year: number;
  /** When the photo was taken, as the camera's local time (ISO, no offset). */
  takenAt: string;
}

export type ImmichData =
  | { status: 'loading' }
  | { status: 'unconfigured' }
  | { status: 'error'; message: string }
  | {
      status: 'ok';
      /** Today's date (YYYY-MM-DD) the memories are for. */
      date: string;
      /** Oldest year first; empty when there are no memories today. */
      photos: ImmichPhoto[];
      slideSeconds: number;
      /** `cover` crops to fill the cell; `contain` shows the whole photo on a blurred backdrop. */
      fit: 'cover' | 'contain';
      showCaption: boolean;
      /** A problem with one of the accounts; what's shown may be incomplete. */
      warning?: string;
    };
